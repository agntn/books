---
name: books-find
description: "Find a book by title, author or a half-remembered name with @agntn/books. Use this to compare catalog matches, check reader ratings or pick a record for a closer look."
license: MIT
compatibility: "Use the books tools or the books CLI from @agntn/books. Catalog searches need network access."
---

# Which book?

A search for _Lalka_ can turn up a study guide. Prus didn't write that one. Check the author and the kind of book before picking the first match.

Use `books_providers` to find a catalog that covers the request. For ratings, check that it reports them. Give `books_search` a `query` and a small `limit`. Try the title alone if adding the author buries the book.

```bash
books providers
books search Lalka -p openlibrary -n 3 --json
```

Keep each `matches` entry with its provider. Compare the language, year and authors. For a score, give the scale and vote count when available. A missing rating isn't a zero.

Need a second opinion? Check the terms for automated access first. A search with `provider: "all"` also visits the HTML search pages at Lubimyczytać and Wolne Lektury. In `comparison`, report an `error` separately from an empty `result`.

Pass the chosen `id` and the same `provider` to `books_get`. If two candidates still fit, show both sources and ask for the detail that separates them. For a specific ISBN or a citation, use `books-edition`.
