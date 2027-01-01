import "@fontsource/shippori-mincho/500.css";
import "@fontsource/zen-maru-gothic/400.css";
import { notFound } from "next/navigation";
import { documents, ShopFooter } from "../../shop-footer";

export function generateStaticParams() {
  return Object.keys(documents).map(document => ({ document }));
}

export default async function Guide({ params }: { params: Promise<{ document: string }> }) {
  const { document } = await params;
  if (!Object.hasOwn(documents, document)) notFound();
  return (
    <div className="flex min-h-screen flex-col bg-[#f8f2e7] text-[#392a1e]" style={{fontFamily:'"Zen Maru Gothic", sans-serif'}}>
      <header className="bg-[#332217] px-6 py-4 text-xl text-[#fff8e9]">編む本</header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-12">
        <h1 className="mb-6 border-b border-[#d8c9b3] pb-4 text-2xl" style={{fontFamily:'"Shippori Mincho", serif'}}>
          {documents[document as keyof typeof documents]}
        </h1>
        <p>検証用ページです。現在、掲載の準備をしています。</p>
      </main>
      <ShopFooter />
    </div>
  );
}
