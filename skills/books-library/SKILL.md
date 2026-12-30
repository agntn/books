---
name: books-library
description: "Use @agntn/books in JavaScript or TypeScript. Choose this for code that validates or converts ISBNs, selects a catalog, handles lookup failures or reads text in chunks."
license: MIT
compatibility: "Install @agntn/books in a project on a Node.js version supported by its engines field. The example uses an ES module. ISBN checks run offline."
---

# Look up a book from code

Check the number before spending a request. Run this in an `.mjs` file:

```js
import { isbn13To10, toIsbn13 } from "@agntn/books";

const isbn = toIsbn13("0-306-40615-2");
if (!isbn) throw new Error("Check the ISBN on the book");
console.log(isbn, isbn13To10(isbn));
```

Expect `9780306406157 0306406152`. Keep both as strings. `isbn13To10` returns `undefined` for a valid ISBN starting with `979`. Ten digits can't do every job.

## One answer or several?

- For the first record, await `bookWithFallback({ isbn })`. Keep `provider` with `result`. `skipped` explains earlier misses. A transport failure can stop the walk, so a rejected promise doesn't mean every catalog came up empty.
- To compare editions, await `bookAll({ isbn })`. Check each provider's `error` before reading its `result`. For a title search, `searchAll` also visits HTML search pages. Check their terms before automating access.
- For a known catalog ID, bind `requireOperation(create(provider), "book")` and call it with `{ id }`. Import both helpers from `@agntn/books`. An ID belongs to one catalog.

Reading text? `textWithFallback` puts the first slice in `result`. Pin subsequent calls to the same provider and book with `requireOperation(create(provider), "text")`. That method returns the slice directly. Pass each slice's `nextOffset` as `offset` in the second argument and stop when it disappears.
