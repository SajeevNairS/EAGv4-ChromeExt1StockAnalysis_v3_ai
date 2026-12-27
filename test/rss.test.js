import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRss, decodeEntities, stripHtml } from "../src/lib/rss.js";

const RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
<title>Example Finance</title>
<item>
  <title>NVDA &amp; AI: the &#8220;big&#8221; story</title>
  <link>https://example.com/nvda-1</link>
  <description><![CDATA[<p>Full <b>story</b> here.</p>]]></description>
  <pubDate>Sun, 27 Dec 2026 02:52:01 +0000</pubDate>
  <dc:creator>Jane Doe</dc:creator>
  <guid isPermaLink="false">guid-1</guid>
</item>
<item>
  <title>Duplicate</title>
  <link>https://example.com/dup</link>
  <pubDate>Sat, 26 Dec 2026 10:00:00 +0000</pubDate>
  <guid isPermaLink="false">guid-1</guid>
</item>
<item>
  <title>Google News style</title>
  <link>https://news.google.com/rss/articles/abc</link>
  <pubDate>Sat, 26 Dec 2026 09:00:00 +0000</pubDate>
  <source url="https://www.fool.com">The Motley Fool</source>
</item>
<item>
  <title>No link — dropped</title>
  <pubDate>Sat, 26 Dec 2026 08:00:00 +0000</pubDate>
</item>
<item>
  <link>https://example.com/no-title</link>
  <pubDate>Sat, 26 Dec 2026 07:00:00 +0000</pubDate>
</item>
</channel>
</rss>`;

test("parseRss: RSS 2.0 fields, CDATA, entities, dedupe by guid", () => {
  const res = parseRss(RSS_FIXTURE);
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 2); // duplicate guid and link/title-less items dropped
  assert.equal(res.items[0].title, 'NVDA & AI: the “big” story');
  assert.equal(res.items[0].description, "Full story here.");
  assert.equal(res.items[0].publishedAt, "2026-12-27T02:52:01.000Z");
  assert.equal(res.items[0].author, "Jane Doe");
  assert.equal(res.items[0].source, null);
  assert.equal(res.items[1].source, "The Motley Fool");
  assert.equal("guid" in res.items[0], false);
});

const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example Atom</title>
  <entry>
    <title>Atom story</title>
    <link rel="self" href="https://example.com/feed"/>
    <link rel="alternate" href="https://example.com/atom-1"/>
    <published>2026-12-26T12:00:00Z</published>
    <summary>Atom summary.</summary>
    <author><name>Atom Author</name></author>
    <id>urn:example:1</id>
  </entry>
</feed>`;

test("parseRss: Atom entries prefer rel=alternate and read published", () => {
  const res = parseRss(ATOM_FIXTURE);
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 1);
  assert.equal(res.items[0].link, "https://example.com/atom-1");
  assert.equal(res.items[0].publishedAt, "2026-12-26T12:00:00.000Z");
  assert.equal(res.items[0].author, "Atom Author");
  assert.equal(res.items[0].description, "Atom summary.");
});

test("parseRss: non-XML and empty input are typed failures", () => {
  assert.deepEqual(parseRss(""), { ok: false, reason: "empty_feed" });
  assert.deepEqual(parseRss("  "), { ok: false, reason: "empty_feed" });
  assert.deepEqual(parseRss("not xml at all"), { ok: false, reason: "not_xml" });
  assert.deepEqual(parseRss(null), { ok: false, reason: "empty_feed" });
});

test("parseRss: a well-formed feed with no items is ok with an empty list", () => {
  assert.deepEqual(parseRss('<rss version="2.0"><channel><title>x</title></channel></rss>'), { ok: true, items: [] });
});

test("parseRss: caps at 30 items and keeps non-HTTP links out", () => {
  const items = Array.from({ length: 35 }, (_, i) => `<item><title>T${i}</title><link>https://example.com/${i}</link><pubDate>Sat, 26 Dec 2026 10:00:00 +0000</pubDate></item>`).join("");
  const res = parseRss(`<rss version="2.0"><channel>${items}</channel></rss>`);
  assert.equal(res.items.length, 30);
  const bad = parseRss('<rss version="2.0"><channel><item><title>x</title><link>ftp://example.com/x</link></item></channel></rss>');
  assert.deepEqual(bad, { ok: true, items: [] });
});

test("decodeEntities and stripHtml handle numeric entities and markup", () => {
  assert.equal(decodeEntities("a &amp; b &#8212; c &#x2019;d"), "a & b — c ’d");
  assert.equal(stripHtml("<p>Hello <b>world</b> &amp; friends</p>"), "Hello world & friends");
});
