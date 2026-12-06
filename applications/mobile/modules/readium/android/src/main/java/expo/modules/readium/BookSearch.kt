@file:OptIn(ExperimentalReadiumApi::class, InternalReadiumApi::class)

package expo.modules.readium

import org.jsoup.Jsoup
import org.jsoup.parser.Parser
import org.readium.r2.shared.ExperimentalReadiumApi
import org.readium.r2.shared.InternalReadiumApi
import org.readium.r2.shared.extensions.toMap
import org.readium.r2.shared.publication.Locator
import org.readium.r2.shared.publication.Publication
import org.readium.r2.shared.publication.services.search.search
import org.readium.r2.shared.util.Try
import org.readium.r2.shared.util.Url
import org.readium.r2.shared.util.data.decodeString
import org.readium.r2.shared.util.data.readDecodeOrNull
import org.readium.r2.shared.util.fromEpubHref
import org.readium.r2.shared.util.getOrElse
import kotlin.math.roundToInt

/**
 * Fork addition: full-text search inside an open publication.
 *
 * Readium's StringSearchService finds the matches. Each match is then mapped
 * to the read-along sentence (media overlay fragment) it falls in, and that
 * fragment id is added to the result locator: the reader can jump straight to
 * the sentence and the audio player can seek to its clip, exactly like a
 * double-tap on that sentence.
 *
 * StringSearchService extracts a resource's text as
 * `Parser.unescapeEntities(Jsoup.parse(html).body().text(), false)` and sets
 * `progression = matchStart / text.length`; the same extraction here turns the
 * progression back into a character offset.
 */
object BookSearch {
    private data class Sentence(val range: IntRange, val fragmentId: String)
    private data class ResourceText(val length: Int, val sentences: List<Sentence>)

    suspend fun search(bookUuid: String, query: String, limit: Int): List<Map<String, Any?>> {
        val publication = BookService.getPublication(bookUuid)
            ?: throw Exception("Publication for book $bookUuid is unopened.")
        val iterator = publication.search(query) ?: return emptyList()

        val found = mutableListOf<Locator>()
        try {
            while (found.size < limit) {
                val page = iterator.next()
                    .getOrElse { throw Exception("Search failed: ${it.message}") }
                    ?: break
                found.addAll(page.locators)
            }
        } finally {
            iterator.close()
        }

        val clipsByHref = BookService.getOverlayClips(bookUuid)
            .groupBy { Url.fromEpubHref(it.textResource) }
        val texts = mutableMapOf<Url, ResourceText?>()

        return found.take(limit).map { locator ->
            val clips = clipsByHref[locator.href]
            val fragment = if (clips.isNullOrEmpty()) {
                null
            } else {
                val text = texts.getOrPut(locator.href) {
                    resourceText(publication, locator.href, clips)
                }
                text?.let { sentenceAt(it, locator.locations.progression) }
            }
            val result = if (fragment != null) {
                locator.copyWithLocations(fragments = listOf(fragment))
            } else {
                locator
            }
            result.toJSON().toMap()
        }
    }

    private suspend fun resourceText(
        publication: Publication,
        href: Url,
        clips: List<OverlayPar>,
    ): ResourceText? {
        val link = publication.linkWithHref(href) ?: return null
        val resource = publication.get(link) ?: return null
        val html = resource.readDecodeOrNull { Try.success(it.decodeString()) }?.getOrNull()
            ?: return null
        val document = Jsoup.parse(html)
        val text = Parser.unescapeEntities(document.body().text(), false)

        // Clips are in document order, so each sentence is searched for after
        // the previous one.
        val sentences = mutableListOf<Sentence>()
        var cursor = 0
        for (clip in clips) {
            val element = document.getElementById(clip.fragmentId) ?: continue
            val sentenceText = Parser.unescapeEntities(element.text(), false)
            if (sentenceText.isEmpty()) continue
            val start = text.indexOf(sentenceText, cursor)
            if (start < 0) continue
            sentences.add(Sentence(start until start + sentenceText.length, clip.fragmentId))
            cursor = start + sentenceText.length
        }
        if (sentences.isEmpty()) return null
        return ResourceText(text.length, sentences)
    }

    private fun sentenceAt(text: ResourceText, progression: Double?): String? {
        if (progression == null) return null
        val offset = (progression * text.length).roundToInt()
        text.sentences.firstOrNull { offset in it.range }?.let { return it.fragmentId }
        // Between sentences (a heading, say): take the last one that started
        // before the match, or the first one.
        return (text.sentences.lastOrNull { it.range.first <= offset } ?: text.sentences.first())
            .fragmentId
    }
}
