export type AozoraGaijiImageFallback = {
  src: string;
  alt: string;
  sourceUrl: string;
};

const FALLBACKS = new Map<string, AozoraGaijiImageFallback>([
  ["▭\u20d2", {
    src: "/aozora-gaiji/bisected-rectangle.svg",
    alt: "垂直二等分線のある白い長方形",
    sourceUrl: "https://www.aozora.gr.jp/cards/002237/files/60556_78257.html",
  }],
  ["⦅", {
    src: "/aozora-gaiji/1-02-54.png",
    alt: "始め二重括弧",
    sourceUrl: "https://www.aozora.gr.jp/gaiji/1-02/1-02-54.png",
  }],
  ["⦆", {
    src: "/aozora-gaiji/1-02-55.png",
    alt: "終わり二重括弧",
    sourceUrl: "https://www.aozora.gr.jp/gaiji/1-02/1-02-55.png",
  }],
]);

/** Only source-provided gaiji whose Unicode glyph is absent from the pinned Noto font. */
export function aozoraGaijiImageFallback(character: string): AozoraGaijiImageFallback | null {
  return FALLBACKS.get(character) ?? null;
}
