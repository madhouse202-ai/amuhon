# 第4工程 第5弾　あなたの一冊とお届け先

## A　05795fe からの経路確認

- 通常経路は /api/orders が配送先を受け取らず、prepare_amuhon_preprint で版とジョブを固定する。complete_amuhon_preprint 後、status の filesVerified と get_amuhon_order_checkout_status の DB 見積を取得できる。配送先確定は confirm_amuhon_preprint_delivery が検査済みの版を照合して draft から preparing へ進める。Checkout は別途照合する。
- この経路の開始・再開を /final に移し、/order では同じ版と金額を再確認する。DB、RPC、Worker の変更なし。ローカルでも両 PREPRINT フラグを明示したテスト環境と専用キューの Worker が必要。Vercel preview 用の自動起動は localhost から動かない。
- 現在のローカル既定は旧開発用アップロード。注文作成に配送先必須で、ジョブがないため後付け RPC は拒否される。旧経路は互換用に維持し、新しい通常経路へ暗黙に切り替えない。旧経路自体の順序変更には保存・再開・配送先登録・決済条件の再設計が必要で対象外。実環境の設定変更なし。
- 次は表示、通常経路の価格照合、配送先、検証の順。

## B　完成画面の外観
大きな表紙、収録順の目次、編者欄、編集導線を変更。印刷ページとプレビュー生成は維持。C の購入欄と合わせて画面検証予定。

## C　先に仕上がりと価格を照合
通常経路の開始・ポーリング・再試行を /final に移動。未決済版の変更時は明示操作後に既存の安全な取消処理へ。/order は登録を開始せず、注文ID・版・検査・価格を照合。保存する確認値は配送先を含まず、サーバー再照合必須。次は配送先表示と結合確認。

## D　お届け先
通常フォームは書影、小さな注文概要、配送先・連絡先に整理。入力検証、訂正、最終確認、同意は保持。次は API を隔離した幅別確認、価格・復旧・権利の回帰。

## E　ローカル検証と引き継ぎ

- A〜D の通常経路を実装。編集3段階に続き、4 お届け先を入力、5 お支払い。PC購入欄に書影を追加し、スマートフォンは下部固定。価格版・円建て・金額・検査・注文版の不一致では次へ進ませない。変更後の取消承認は照合した旧注文IDに限定。
- 変更先は app/creation-progress.tsx、app/final/{page,purchase-panel}.tsx、app/order/page.tsx、app/purchase.module.css、lib/{preprint-browser,purchase-quote}.ts、tests/{purchase-quote,preprint-flow,cover-navigation,print-data-protection}.test.mjs と本記録。
- 中断時の境界試験は新規試験データが旧料金を使っていた。現行の24〜50ページは1,480円、52ページは1,980円。価格表は変更なし。ESLintの描画中ref参照は取消先をstateで表示する方式に変更。旧2件は下書きの例外処理と受付ゲート追加で旧構文に一致しなくなった。実保存形式で旧自由表紙の復元・破損時の拒否、受付停止を含む判定とファイル入力非表示の検査範囲を確認。
- TypeScript・対象ESLint合格。Nodeは order-draft-route、order-pricing、order-price-versioning-migration、preprint-flow、purchase-quote、cover-navigation、print-data-protection の計33件合格（重複除外）。権利対象外409・注文作成なし、実statusハンドラーとモックRPCによる配送前価格取得・Checkout不可、価格境界・通信復帰・旧注文取消を含む。
- 隔離Chrome、合成下書き、APIモック。1440/1280/390/320pxで両画面に横あふれなし。基本、植物版画3色、旧自由の切替と再照合、24ページ・1,480円の画面間一致、キーボード、再読込、通信断、価格不一致時の配送先送信拒否、連打でも登録1回、失敗後の再試行を確認。実端末・実DB・実Worker・実決済は未検証。検証用サーバーは停止。
- 次は運営者の画面確認。localhost:3000/final はHTTP 200で旧経路。通常経路の実接続検証はテスト専用環境で両PREPRINTフラグ、対応Worker・キュー・環境照合を確認してから行う。環境切替・旧アップロード方式の構造変更・第5工程は未承認で未着手。本番受付・削除保留の設定は変更なし。
