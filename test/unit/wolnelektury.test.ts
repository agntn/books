import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { InvalidInputError, NotFoundError } from "../../src/core/errors.ts";
import { formatBook } from "../../src/core/format.ts";
import { create } from "../../src/core/registry.ts";
import { FAKE_TEXT_BYTES, WOLNELEKTURY_BOOK, calledUrl, stubRoutes } from "../helpers.ts";
import "../../src/providers/wolnelektury.ts";

/** Result page shape captured from `/szukaj/?q=` during the API audit. */
const SEARCH_PAGE = `<html><body><div class="l-books__grid">
<article class="l-books__item">
  <figure class="l-books__item__img"><a href="/katalog/lektura/placeholder/"><img alt="Placeholder Powieść"></a></figure>
  <h3 class="s"><a href="/katalog/autor/placeholder-prus/">Placeholder Prus</a></h3>
  <h2 class="s"><a href="/katalog/lektura/placeholder/">Placeholder Powieść</a></h2>
  <span class="other-info s">Epika Powieść Pozytywizm</span>
</article>
<article class="l-books__item">
  <h3 class="s"><a href="/katalog/autor/other/">Other Author</a></h3>
  <h2 class="s"><a href="/katalog/lektura/other/">Other Book</a></h2>
</article>
</div></body></html>`;

const ROUTES = {
  "/szukaj/": { body: SEARCH_PAGE, html: true },
  "/api/books/placeholder/": { body: WOLNELEKTURY_BOOK },
  "placeholder.txt": { body: "", bytes: FAKE_TEXT_BYTES },
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("wolnelektury provider", () => {
  it("serves search, records and texts, but knows nothing of ISBNs", () => {
    expect(create("wolnelektury").capabilities).toEqual({
      search: true,
      book: true,
      text: true,
      searchText: false,
      isbn: false,
      ratings: false,
    });
  });

  it("reads title, author and slug off the result page", async () => {
    stubRoutes(ROUTES);

    const matches = await create("wolnelektury").search!("placeholder", { limit: 1 });

    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      title: "Placeholder Powieść",
      authors: ["Placeholder Prus"],
      id: "placeholder",
      language: "pol",
      url: "https://wolnelektury.pl/katalog/lektura/placeholder/",
    });
  });

  it("searches by title and skips the same title by a different author", async () => {
    const page = SEARCH_PAGE.replace("Other Book", "Placeholder Powieść").replace(
      "Other Author",
      "Łucja Pruska",
    );
    const fetch = stubRoutes({
      ...ROUTES,
      "/szukaj/": { body: page, html: true },
      "/api/books/other/": {
        body: { title: "Placeholder Powieść", authors: [{ name: "Łucja Pruska" }] },
      },
    });

    const book = await create("wolnelektury").book({
      title: "Placeholder Powieść",
      author: " łUCJA  Pruska ",
    });

    expect(new URL(calledUrl(fetch.mock.calls[0])).searchParams.get("q")).toBe(
      "Placeholder Powieść",
    );
    expect(book.id).toBe("other");
    expect(book.authors).toEqual(["Łucja Pruska"]);
  });

  it("finds the text by a coauthor's surname", async () => {
    const page = SEARCH_PAGE.replace(
      "Placeholder Prus</a>",
      'First Writer</a><a href="/katalog/autor/second/">Placeholder Prus</a>',
    );
    stubRoutes({ ...ROUTES, "/szukaj/": { body: page, html: true } });
    const provider = create("wolnelektury");
    const [hit] = await provider.search!("Placeholder Powieść", { limit: 1 });
    expect(hit?.authors).toEqual(["First Writer", "Placeholder Prus"]);
    const text = await provider.text!(
      { title: "Placeholder Powieść", author: "Prus" },
      { maxBytes: 9 },
    );
    expect(text.text).toBe("Rozdział");
  });

  it.each(["Other Writer", "rus", "Placeholder"])(
    "refuses a different author: %s",
    async (author) => {
      const fetch = stubRoutes(ROUTES);
      await expect(
        create("wolnelektury").book({ title: "Placeholder Powieść", author }),
      ).rejects.toThrow(NotFoundError);
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the first hit when no author is given", async () => {
    stubRoutes(ROUTES);
    const book = await create("wolnelektury").book({ title: "Placeholder Powieść" });
    expect(book.id).toBe("placeholder");
  });

  it("maps a record and normalizes the digital edition's ISBN", async () => {
    stubRoutes(ROUTES);

    const book = await create("wolnelektury").book({ id: "placeholder" });

    expect(book).toMatchObject({
      provider: "wolnelektury",
      title: "Placeholder Powieść",
      authors: ["Placeholder Prus"],
      // The record prints it as "ISBN 978-83-288-3733-1".
      isbn13: "9788328837331",
      isbnFormat: "EPUB",
      languages: ["pol"],
      id: "placeholder",
    });
    expect(book.subjects).toEqual(["Pozytywizm", "Powieść", "Epika"]);
    expect(book.formats?.map((format) => format.type)).toEqual([
      "text/plain; charset=utf-8",
      "application/epub+zip",
      "application/pdf",
    ]);
  });

  it("keeps the ebook ISBN off the source edition", async () => {
    const xml = "https://wolnelektury.pl/media/book/xml/placeholder.xml";
    const header = `<dc:source.URL/><dc:source xml:lang="pl">Druk &amp; Syn,
      Łódź 1920</dc:source>`;
    const fetch = stubRoutes({
      "/api/books/placeholder/": { body: { ...WOLNELEKTURY_BOOK, xml } },
      "placeholder.xml": { body: "", bytes: new TextEncoder().encode(header) },
    });
    const book = await create("wolnelektury").book({ id: "placeholder" });
    expect(book.sourceEdition).toEqual({ citation: "Druk & Syn, Łódź 1920", url: xml });
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("range")).toBe("bytes=0-8191");
    expect(formatBook(book)).toContain("ISBN-13 (EPUB): 9788328837331");
    expect(formatBook(book)).toContain("Source edition: Druk & Syn, Łódź 1920");
    expect(formatBook(book)).toContain(`Edition metadata: ${xml}`);
  });

  it("keeps the PDF record when the XML file is missing", async () => {
    const xml = "https://wolnelektury.pl/media/book/xml/missing.xml";
    stubRoutes({
      "/api/books/placeholder/": { body: { xml, isbn_pdf: "9788328837331" } },
    });
    const book = await create("wolnelektury").book({ id: "placeholder" });
    expect(book.isbnFormat).toBe("PDF");
    expect(book).not.toHaveProperty("sourceEdition");
  });

  it("does not cite a truncated header or invent an ISBN", async () => {
    const xml = "https://wolnelektury.pl/media/book/xml/placeholder.xml";
    stubRoutes({
      "/api/books/placeholder/": { body: { xml } },
      "placeholder.xml": { body: "", bytes: new TextEncoder().encode("<dc:source>Part") },
    });
    const book = await create("wolnelektury").book({ id: "placeholder" });
    expect(book).not.toHaveProperty("sourceEdition");
    expect(book).not.toHaveProperty("isbnFormat");
  });

  it("reads the text file as a slice, keeping Polish characters whole", async () => {
    stubRoutes(ROUTES);

    const text = await create("wolnelektury").text!({ id: "placeholder" }, { maxBytes: 9 });

    expect(text.text).toBe("Rozdział");
    expect(text.bytes).toBe(9);
    expect(text.nextOffset).toBe(9);
    expect(text.attribution).toMatch(/Wolne Lektury/);
  });

  it("points at the volumes when the record is a multi-volume shell", async () => {
    stubRoutes({
      ...ROUTES,
      "/api/books/placeholder/": {
        body: {
          ...WOLNELEKTURY_BOOK,
          txt: "",
          children: [{ slug: "placeholder-tom-pierwszy" }, { slug: "placeholder-tom-drugi" }],
        },
      },
    });

    await expect(create("wolnelektury").text!({ id: "placeholder" })).rejects.toThrow(
      /placeholder-tom-pierwszy, placeholder-tom-drugi/,
    );
  });

  it("refuses an id that is not a catalog slug", async () => {
    stubRoutes(ROUTES);
    await expect(create("wolnelektury").book({ id: "Nie Slug" })).rejects.toThrow(
      InvalidInputError,
    );
  });

  it("reports a title the library does not have as not found", async () => {
    stubRoutes({ ...ROUTES, "/szukaj/": { body: "<html></html>", html: true } });
    await expect(create("wolnelektury").book({ title: "nothing" })).rejects.toThrow(NotFoundError);
  });
});
