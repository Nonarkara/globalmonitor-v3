import test from 'node:test';
import assert from 'node:assert/strict';

import { parseRssItems } from '../server/lib/regionalNewsIngest.mjs';

test('parseRssItems reads Bing News:Source tags', () => {
    const xml = `<?xml version="1.0"?><rss><channel>
<item>
<title>Strait tension after drill</title>
<link>http://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fexample.com%2fa</link>
<pubDate>Thu, 13 Aug 2026 04:13:00 GMT</pubDate>
<News:Source>Reuters</News:Source>
</item>
</channel></rss>`;
    const items = parseRssItems(xml, 6, 'Bing News');
    assert.equal(items.length, 1);
    assert.equal(items[0].title, 'Strait tension after drill');
    assert.equal(items[0].source, 'Reuters');
});

test('parseRssItems falls back to the named source', () => {
    const xml = `<rss><channel><item><title>Keep going</title><link>https://example.com/b</link></item></channel></rss>`;
    const items = parseRssItems(xml, 6, 'BBC');
    assert.equal(items[0].source, 'BBC');
});

test('BBC fallback keeps a named-place query on its place', async () => {
    const { topicTerms, topicMatcher } = await import('../server/lib/regionalNewsIngest.mjs');
    const kenya = 'Kenya and DR Congo agree to restore ties after tensions over conflict';
    assert.deepEqual(topicTerms('"Myanmar" conflict OR border OR refugee OR junta'), ['myanmar']);
    assert.equal(topicMatcher('"Myanmar" conflict OR border OR refugee OR junta')(kenya), false);
    assert.equal(topicMatcher('Sudan OR Sahel OR "DR Congo" OR Ethiopia conflict')(kenya), true);
    assert.equal(topicMatcher('"Myanmar" conflict')("Myanmar's junta bombs a village"), true);
    // a query that names nothing keeps its generic words
    assert.deepEqual(topicTerms('armed conflict OR war OR ceasefire -sport'), ['armed', 'conflict', 'ceasefire']);
});

test('BBC fallback names match whole words, and multi-word names stay together', async () => {
    const { topicTerms, topicMatcher } = await import('../server/lib/regionalNewsIngest.mjs');
    const storm = 'Severe Thanksgiving storms leave roads flooded and trees fallen';
    const adhd = 'A clinic is offering to reassess ADHD diagnoses - and hundreds of people are interested';
    assert.equal(topicMatcher('Indonesia technology OR Gojek OR GoTo OR startup OR EV battery')(storm), false);
    assert.equal(topicMatcher('Cambodia breaking news OR Hun Manet OR election')(adhd), false);
    assert.equal(topicMatcher('Laos technology OR digital OR Belt and Road OR rail')(storm), false);
    assert.equal(topicMatcher('Singapore breaking news OR MAS OR cyber OR alert')('Hamas says talks stalled before Christmas'), false);
    assert.ok(topicTerms('Cambodia breaking news OR Hun Manet OR election').includes('hun manet'));
    assert.deepEqual(topicTerms('Chiang Mai PM2.5 OR haze'), ['chiang mai', 'pm2.5']);
    assert.ok(topicTerms('Laos technology OR Belt and Road OR rail').includes('belt and road'));
    assert.equal(topicMatcher('Cambodia breaking news OR Hun Manet')('Hun Manet meets ASEAN leaders'), true);
});
