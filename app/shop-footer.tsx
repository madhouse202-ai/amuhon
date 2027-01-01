export const documents = {
  terms: "利用規約",
  privacy: "プライバシーポリシー",
  commerce: "特定商取引法に基づく表記",
  contact: "お問い合わせ",
};

export function ShopLinks() {
  return (
    <nav aria-label="ご利用案内" className="flex flex-wrap justify-center gap-x-5 text-sm">
      {Object.entries(documents).map(([slug, label]) => (
        <a key={slug} href={`/guide/${slug}`} target="_blank" rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center underline underline-offset-4">
          {label}<span className="sr-only">（別のタブで開きます）</span>
        </a>
      ))}
    </nav>
  );
}

export function ShopFooter() {
  return (
    <footer className="print-controls mt-6 w-full border-t border-[#d8c9b3] bg-[#f8f2e7] px-4 py-4 text-center text-[#45372c] print:hidden">
      <ShopLinks />
      <small>© 2026 編む本</small>
    </footer>
  );
}
