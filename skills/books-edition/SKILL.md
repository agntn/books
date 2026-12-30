---
name: books-edition
description: "Identify a book edition by ISBN or catalog ID with @agntn/books. Use this for a bibliographic citation, a publisher or publication date, or the print source behind a digital edition."
license: MIT
compatibility: "Use the books_get tool or the books CLI from @agntn/books with network access."
---

# Which edition goes in the citation?

Give `books_get` an `isbn` as a string. Keep leading zeros and a final `X`. The CLI treats a number with a bad check digit as a title, so check a suspect number with `isIsbn` from `@agntn/books` first.

```bash
books get 9788375780635 -p openlibrary --json
```

Compare the requested number with `book.isbn10` or `book.isbn13` in the same form. Check the publisher and date against the copy in hand. A work can have dozens of editions. Its first publication year won't date this copy.

Have a catalog ID instead? Send `id` with the `provider` that returned it. A title alone calls for `books-find` first.

```bash
books get --id kamizelka -p wolnelektury --json
```

Check `book.isbnFormat`. If it says `EPUB`, the number belongs to the ebook. The print edition didn't come with a download button. For the print source, quote `book.sourceEdition.citation` and link to `book.sourceEdition.url`.

If the citation is missing or the numbers disagree, link to the record and say which detail is still unconfirmed. Don't fill it in from another edition.
