---
name: books-scans
description: "Locate a quote inside a scanned book with @agntn/books. Use this to find a phrase in Internet Archive scans, check its page or read a little context before or after it."
license: MIT
compatibility: "Use books_text_search and books_text_follow or the books CLI from @agntn/books with network access."
---

# Find the page with the quote

Give `books_text_search` a few distinctive words in their original order as `query`. The words have to sit together. A long sentence gives OCR more chances to get one wrong.

```bash
books search-text "happy families are all alike" -n 3 --json
```

Check `search.matches` for the right title, author and year. Which page? `search.page` counts pages of results. The match's `page` comes from the scan index, when available. Open the match's `url` to verify the wording and printed page.

Pass the match's `id` as `book` (`--book`). An ISBN or Open Library work ID won't do. The search still ranks the whole collection. No luck? Try a rarer phrase. If `search.nextPage` is present, pass it as `page` with the same query, book and limit. An empty page doesn't rule out the quote.

For nearby context, give `books_text_follow` the matched phrase and scan ID. Set `backward` for the words before it. Check `read.stop` before quoting `read.passage`. A lost match or a repeated passage isn't the end of the book. Stop once the quote is clear. For a continuous public domain text, use `books-read`.
