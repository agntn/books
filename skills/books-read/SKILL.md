---
name: books-read
description: "Read or resume a public domain book with @agntn/books. Use this for a passage from Project Gutenberg or Wolne Lektury, especially when a byte offset marks the place."
license: MIT
compatibility: "Use the books_text tool or the books CLI from @agntn/books with network access."
---

# Keep a bookmark in bytes

Choose a provider with `text` in `books_providers`. Give `books_text` the `id` from that provider's search, or a `title` and optional `author`. Check the terms before automating a title search on Wolne Lektury. An ISBN won't open the book. For a phrase in a scan, use `books-scans`.

```bash
books text --id 84 -p gutendex -b 512 --json
```

Check `slice.title` and `slice.authors` before quoting `slice.text`. Keep the source URL, starting offset and attribution. Leave the Gutenberg licence header intact.

Need the next passage? Repeat the same request with `slice.nextOffset` as `offset` (`-o` in the CLI). In plain text, use the number after “read on from”. Stop when there's no next offset or the requested passage is complete.

Counting letters loses your place. Even `ł` takes two bytes. A slice can end early to keep a character whole, so don't add the requested `maxBytes` yourself. If the first character won't fit, increase the budget to at least four bytes and retry at the same offset.
