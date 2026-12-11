import type { CatalogSourceMetadata } from "./book";

export type PrivateDemoWorkDefinition = {
  id: string;
  catalogId: string;
  title: string;
  author: string;
  cardUrl: string;
  xhtmlUrl: string;
  textVersion: string;
  cardMetadata: CatalogSourceMetadata;
  fileMetadata: CatalogSourceMetadata;
};

/** Exact private-demo books from the user's chosen Aozora source editions. */
export const PRIVATE_DEMO_SELECTED_WORKS: readonly PrivateDemoWorkDefinition[] = [
  {
    id: "16",
    catalogId: "000016",
    title: "秋",
    author: "芥川 竜之介",
    cardUrl: "https://www.aozora.gr.jp/cards/000879/card16.html",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000879/files/16_14570.html",
    textVersion: "新字旧仮名",
    cardMetadata: {
      firstPublication: "「中央公論」1920（大正9）年4月",
      baseText: "現代日本文學大系 43 芥川龍之介集",
      basePublisher: "筑摩書房",
      inputter: "j.utiyama",
      proofreader: "野口英司",
    },
    fileMetadata: {
      firstPublication: "「中央公論」1920（大正9）年4月",
      baseText: "現代日本文学大系43芥川龍之介集",
      basePublisher: "筑摩書房",
      inputter: "j.utiyama",
      proofreader: "野口英司",
    },
  },
  {
    id: "4872",
    catalogId: "004872",
    title: "愛読書の印象",
    author: "芥川 竜之介",
    cardUrl: "https://www.aozora.gr.jp/cards/000879/card4872.html",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000879/files/4872_21839.html",
    textVersion: "新字旧仮名",
    cardMetadata: {
      firstPublication: "「文章倶楽部 第5年第8号」1920（大正9）年8月1日",
      baseText: "芥川龍之介全集 第一巻",
      basePublisher: "岩波書店",
      inputter: "砂場清隆",
      proofreader: "高柳典子",
    },
    fileMetadata: {
      firstPublication: "「文章倶楽部 第5年第8号」1920（大正9）年8月1日",
      baseText: "芥川龍之介全集 第六巻",
      basePublisher: "岩波書店",
      inputter: "砂場清隆",
      proofreader: "高柳典子",
    },
  },
];

/** A separate, explicitly requested 120-page owner-only rehearsal selection. */
export const PRIVATE_DEMO_120_WORKS: readonly PrivateDemoWorkDefinition[] = [
  {
    id: "68",
    catalogId: "000068",
    title: "神神の微笑",
    author: "芥川 竜之介",
    cardUrl: "https://www.aozora.gr.jp/cards/000879/card68.html",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000879/files/68_15177.html",
    textVersion: "新字新仮名",
    cardMetadata: {
      firstPublication: "新小説 1922（大正11）年1月",
      baseText: "芥川龍之介全集4",
      basePublisher: "筑摩書房",
      inputter: "j.utiyama",
      proofreader: "かとうかおり",
    },
    fileMetadata: {
      firstPublication: "新小説 1922（大正11）年1月",
      baseText: "芥川龍之介全集4",
      basePublisher: "筑摩書房",
      inputter: "j.utiyama",
      proofreader: "かとうかおり",
    },
  },
  {
    id: "866",
    catalogId: "000866",
    title: "ある宇宙塵の秘密",
    author: "海野 十三",
    cardUrl: "https://www.aozora.gr.jp/cards/000160/card866.html",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000160/files/866_23839.html",
    textVersion: "新字新仮名",
    cardMetadata: {
      firstPublication: "",
      baseText: "十八時の音楽浴",
      basePublisher: "早川書房",
      inputter: "大野晋",
      proofreader: "もりみつじゅんじ",
    },
    fileMetadata: {
      firstPublication: "",
      baseText: "十八時の音楽浴",
      basePublisher: "早川書房",
      inputter: "大野晋",
      proofreader: "もりみつじゅんじ",
    },
  },
  {
    id: "4563",
    catalogId: "004563",
    title: "悪獣篇",
    author: "泉 鏡花",
    cardUrl: "https://www.aozora.gr.jp/cards/000050/card4563.html",
    xhtmlUrl: "https://www.aozora.gr.jp/cards/000050/files/4563_24909.html",
    textVersion: "新字新仮名",
    cardMetadata: {
      firstPublication: "",
      baseText: "泉鏡花集成4",
      basePublisher: "筑摩書房",
      inputter: "門田裕志",
      proofreader: "土屋隆",
    },
    fileMetadata: {
      firstPublication: "",
      baseText: "泉鏡花集成4",
      basePublisher: "筑摩書房",
      inputter: "門田裕志",
      proofreader: "土屋隆",
    },
  },
];

/**
 * Match the saved draft to the selected official editions using stable source
 * identity. Older drafts may encode the catalog ID differently; the server
 * still replaces it with the canonical Aozora ID after this full match.
 */
export function matchesPrivateDemoDraftWorks(
  works: readonly { title: string; author: string; cardUrl: string; xhtmlUrl: string }[],
): boolean {
  return works.length === PRIVATE_DEMO_SELECTED_WORKS.length &&
    works.every((work, index) => {
      const expected = PRIVATE_DEMO_SELECTED_WORKS[index];
      return Boolean(expected && work.title === expected.title && work.author === expected.author &&
        work.cardUrl === expected.cardUrl && work.xhtmlUrl === expected.xhtmlUrl);
    });
}
