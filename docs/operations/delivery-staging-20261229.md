# 配送先登録環境の復旧 12月29日

## 1　接続先照合・ローカル設定
開始点 e6cb52c。Windows Stripe CLIのOAuth認証、編む本サンドボックス名、testモードを確認。テスト鍵によるアカウント照会はHTTP 200でID一致。既存.env.localにSTRIPE_CHECKOUT_ACCOUNT_IDのみ追記。秘密値とIDは記録しない。決済操作なし。

## 2　staging移行前
amuhon-stagingはPostgreSQL 17.11。履歴39件、末尾20261220123656。注文21件（paid 10件）、台帳作品17,840件。amuhonのpublicテーブルにRLS無効なし、未検証制約なし。P3-01の対象番号は履歴になく、preprint_jobsも関連RPCも未作成。sourcesとrequest_digestは共に未作成で旧版適用の兆候なし。決済環境テーブルも未作成。次は実定義・保全データを隔離復元し、12月21日以降24件の依存順を検証。まだ実DBに変更なし。
## 3　隔離移行と適用範囲
Windows本人専用の %LOCALAPPDATA%/amuhon-backups/20261229-delivery にschema.sql（public）、rows.sql（public、supabase_migrations）を保全。個人情報を含むため共有・Git登録禁止。Storage本体・Authは変更対象外。復旧は新しい隔離先でロール・履歴テーブルを用意し、定義→データの順で復元後に突合する。実DBへの上書き復元は行わない。
Docker PostgreSQL 17（ネットワークなし）で実バックアップを復元し、20261221000100〜20261227000900の24件を順に適用。移行前38テーブルの元の列で全行と件数を比較し一致。RLS無効・未検証制約・anon実行可能な対象RPCは0件。2列あり。環境照合は同一テストのみに成功。CLI 3.6.0で別ディレクトリにstaging実履歴39件を取得し、後続24件のファイル一致とdry-runの対象・順序一致を確認。次はstaging実適用と結果照合、テスト環境固定。
## 4　staging実適用と決済固定
bd4aebdの試験後、CLIのdry-run・ファイル照合を再確認し、stagingのみに20261221000100〜20261227000900の24件を順番どおり適用。既存39件の履歴は変更なし。合計63件。移行前後の注文21件（paid 10件）と台帳情報の比較値一致。新設2列NOT NULLを確認。RLS無効、未検証制約、anon/authenticatedの対象RPC実行権限はいずれも0。旧削除RPCはservice_roleでも実行不可。
空の決済環境テーブルに照合済みテストアカウント・livemode=falseを1件だけ登録。実RPCのHTTP 200で一致時true、別アカウントと別モードはfalse。次は実アプリのダミー配送先1件の確認結果を記録する。再適用・設定上書き不要。
