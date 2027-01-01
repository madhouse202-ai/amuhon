import { ShopFooter } from "./shop-footer";
import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import Image from "next/image";
import Link from "next/link";
import styles from "./page.module.css";

function Book() {
  return (
    <svg viewBox="0 0 60 48" aria-hidden="true">
      <path d="M30 12Q23 5 7 8v31q14-3 23 3 9-6 23-3V8q-16-3-23 4v30" />
      <path d="M7 13H3v30q14-2 27 1 13-3 27-1V13h-4" />
    </svg>
  );
}

const steps = [
  {
    title: "作品を選ぶ",
    icon: <Book />,
    body: <>青空文庫の名作から、<br />好きな作品を集めます。</>,
  },
  {
    title: "本を編集する",
    icon: (
      <svg viewBox="0 0 60 48" aria-hidden="true">
        <path d="M14 19V4h32v15M9 13h5m32 0h5M6 10v6m48-6v6M9 19h42l6 21q1 4-3 4H6q-4 0-3-4zM18 39h24M23 19v3h14v-3" />
        <path strokeWidth="3" strokeDasharray="1 5" d="M12 27h37M15 33h31" />
      </svg>
    ),
    body: <>収録順を決め、編者のことばや<br />表紙をデザインします。</>,
  },
  {
    title: "一冊の本になる",
    icon: (
      <svg viewBox="0 0 60 48" aria-hidden="true">
        <path d="M6 30 25 4l30 5-18 27-27-5c-5-1-6 8-1 9l29 5 17-26V9M38 45q-3-4-1-9m15-22v5L38 40M27 12l15 3-3 4-15-3z" />
      </svg>
    ),
    body: <>あなたが編んだ本を、<br />印刷・製本してお届けします。</>,
  },
];

export default function Home() {
  return (
    <main className={styles.shop}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/" aria-label="編む本 トップ">
          <span aria-hidden="true">📚</span>編む本<small aria-hidden="true">amuhon</small>
        </Link>
        <nav aria-label="メイン">
          <Link href="/create">本を編む</Link>
          <a href="#shelf">作品を探す</a>
          <a href="#about">編む本とは</a>
        </nav>
      </header>

      <section className={styles.hero}>
        <picture>
          <source media="(max-width: 760px)" srcSet="/bookshop/hero-mobile.webp" />
          <Image src="/bookshop/hero-desktop.webp" alt="" width={1774} height={887}
            unoptimized loading="eager" fetchPriority="high" />
        </picture>
        <div className={styles.copy}>
          <h1>あなたの好きな文学を、<br />あなたの一冊に。</h1>
          <p>青空文庫の作品を選び、並べ、<br />ことばを添えて。<br />世界にひとつの本をつくる。</p>
          <Link className={styles.action} href="/create"><Book />本を編みはじめる</Link>
        </div>
      </section>

      <section id="about" className={styles.about}>
        <h2>本を編むという楽しみ</h2>
        <ol>
          {steps.map(({ title, icon, body }, i) => (
            <li key={title}>
              {icon}
              <h3>{i + 1}. {title}</h3>
              <p>{body}</p>
            </li>
          ))}
        </ol>
      </section>

      <section id="shelf" className={styles.shelf}>
        <h2>作品を探す</h2>
        <p>名作の中から、あなたの一冊にふさわしい作品を見つけましょう。</p>
        <Link className={styles.action} href="/create">本棚を見る</Link>
      </section>
      <ShopFooter />
    </main>
  );
}
