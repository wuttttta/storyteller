#!/usr/bin/env bash
# Copy the Git LFS objects referenced by the commits in <range> from
# upstream's LFS store (GitLab) to this repo's (GitHub).
#
# The sync merges upstream with GIT_LFS_SKIP_SMUDGE, so LFS files stay
# pointer files; but GitHub refuses a push that references an LFS object it
# does not have (GH008). Every pointer blob in the pushed commits (also
# intermediate versions) is looked up, downloaded from upstream, checked
# and pushed with `git lfs push --object-id`.
#
# Usage: copy-lfs-objects.sh <upstream-lfs-batch-url> <range>
set -euo pipefail
batch_url=$1
range=$2

mapfile -t pointers < <(
  git rev-list --objects "$range" | cut -d" " -f1 |
    git cat-file --batch-check='%(objecttype) %(objectname) %(objectsize)' |
    awk '$1 == "blob" && $3 < 250 { print $2 }' |
    while read -r blob; do
      content=$(git cat-file -p "$blob")
      if [[ $content == "version https://git-lfs.github.com/spec/v1"* ]]; then
        oid=$(sed -n 's/^oid sha256://p' <<<"$content")
        size=$(sed -n 's/^size //p' <<<"$content")
        echo "$oid $size"
      fi
    done | sort -u
)

if [ ${#pointers[@]} -eq 0 ]; then
  echo "No LFS objects in $range."
  exit 0
fi

git lfs install --local --skip-smudge >/dev/null
lfs_dir=$(git rev-parse --git-common-dir)/lfs/objects
oids=()
for entry in "${pointers[@]}"; do
  read -r oid size <<<"$entry"
  target="$lfs_dir/${oid:0:2}/${oid:2:2}/$oid"
  mkdir -p "$(dirname "$target")"
  href=$(curl -sSf -X POST \
    -H "Accept: application/vnd.git-lfs+json" \
    -H "Content-Type: application/vnd.git-lfs+json" \
    -d "{\"operation\":\"download\",\"transfers\":[\"basic\"],\"objects\":[{\"oid\":\"$oid\",\"size\":$size}]}" \
    "$batch_url" | python3 -c 'import json,sys; o=json.load(sys.stdin)["objects"][0]; print(o["actions"]["download"]["href"])')
  curl -sSf -o "$target" "$href"
  if [ "$(sha256sum "$target" | cut -c1-64)" != "$oid" ]; then
    echo "::error title=LFS copy::checksum mismatch for $oid"
    exit 1
  fi
  oids+=("$oid")
done

echo "Pushing ${#oids[@]} LFS object(s) to origin."
git lfs push --object-id origin "${oids[@]}"
