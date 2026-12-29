# 配送先登録環境の復旧 12月29日

## 1　接続先照合・ローカル設定
開始点 e6cb52c。Windows Stripe CLIのOAuth認証、編む本サンドボックス名、testモードを確認。テスト鍵によるアカウント照会はHTTP 200でID一致。既存.env.localにSTRIPE_CHECKOUT_ACCOUNT_IDのみ追記。秘密値とIDは記録しない。決済操作なし。

## 2　staging移行前
amuhon-stagingはPostgreSQL 17.11。履歴39件、末尾20261220123656。注文21件（paid 10件）、台帳作品17,840件。amuhonのpublicテーブルにRLS無効なし、未検証制約なし。P3-01の対象番号は履歴になく、preprint_jobsも関連RPCも未作成。sourcesとrequest_digestは共に未作成で旧版適用の兆候なし。決済環境テーブルも未作成。次は実定義・保全データを隔離復元し、12月21日以降24件の依存順を検証。まだ実DBに変更なし。
