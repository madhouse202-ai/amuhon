# PDF・通知Worker事象の引き継ぎ

この記録は、本人限定staging注文に対して発生したPDF Workerと通知Workerの失敗について、停止時点で分かっている事実を保存するものです。新たな調査・再実行・状態変更は行っていません。

## 対象と停止方針

- 対象は既存の本人限定テスト注文（識別子はこの資料に記載しません）。
- 今回の依頼を受けた後は、PDF Worker・通知Workerを再実行していません。
- 再注文・再決済・外部メール送信・Scheduler有効化・本番変更は行っていません。
- Schedulerは停止状態を維持する方針です。
- 既存注文の状態をこれ以上変更しない方針です。

## 保存済みの実行結果

- PDF Workerの実行は `invalid_snapshot` で失敗しました。保存済みDB確認では、注文は決済済みテスト注文として識別され、保存スナップショットのハッシュ照合は一致、ページ数は168、金額は2,580円でした。PDF生成物は登録されず、PDF Worker状態は失敗として記録されていました。
- 通知Workerの実行は設定エラーで失敗しました。通知captureはキュー状態で、捕捉済みにはなっておらず、外部メール送信も確認されていません。
- 保存済みの読み取り診断では、通知Workerの実行環境に必要な有効化フラグ、capture-only設定、対象プロジェクト参照、Supabase URL、Secret参照が存在することを真偽値だけで確認しました。Secret値は表示・保存していません。
- 別の限定診断では、通知captureアダプターの設定検査は成功し、Worker引数の形も想定どおりでした。それでも実Worker実行は設定エラーとなりました。
- PDF・通知Workerのイメージはコミットに対応するdigest固定の参照であることを確認済みです。保存済み情報からデプロイコードの版ずれを示す根拠はありません。

## 原因の確定状況

### PDF Worker

`invalid_snapshot` は複数の検証失敗をまとめるエラーコードです。コード上はclaimの形、注文・作品スナップショット、権利情報とポリシー版、作品識別情報、取得本文、取得本文ハッシュ、サイズ制限など複数の条件で発生し得ます。

保存済みの注文スナップショットハッシュ一致とclaim成功相当の記録から、DB側の基本的なスナップショットハッシュ不一致だけでは説明できません。ただし、どの後続条件で失敗したかを示す安全な個別診断コードが実行証跡に残っていないため、根本原因は未確定です。

### 通知Worker

実行時の設定エラーと、事前の環境・アダプター診断の成功が食い違っています。イメージの版ずれを示す証拠もありません。実行時にどの設定条件へ入ったかを特定する診断情報が不足しており、根本原因は未確定です。

## 検証状況

- 保存済みの限定実行・読み取り診断は上記のとおりです。
- 今回の停止判断後に追加したコード修正や回帰テストはありません。
- Workerの本番相当実行、PDF生成、通知captureの成功は確認できていません。
- 権利・ハッシュ・決済の安全条件を緩めていません。

## Git作業状態

直前に確認したブランチは `codex/pdf-preview-fix-20261118`、HEADは `07c644626cf94dccbd0c012fdfdfec0eefe4e918` です。この記録作成以外の既存変更は編集していません。以下は停止直前に確認された未コミット状態であり、ステージング・コミット・pushは行っていません。

変更済みファイル

- `app/admin/login/login-form.tsx`
- `app/admin/orders/private-staging-order-flow-client.tsx`
- `app/api/admin/private-staging-order-flow/[id]/worker/route.ts`
- `app/api/private-staging-order-flow/route.ts`
- `app/order/page.tsx`
- `lib/admin-auth.ts`
- `lib/admin-authorization.ts`
- `lib/private-staging-order-flow-contract.ts`
- `lib/private-staging-order-flow.ts`
- `supabase/.temp/cli-latest`
- `tests/private-staging-order-flow-contract.test.mjs`
- `tsconfig.json`

未追跡ファイル

- `-`
- `scripts/Start-PrivateStagingDev.ps1`
- `supabase/.temp/gotrue-version`
- `supabase/.temp/linked-project.json`
- `supabase/.temp/pooler-url`
- `supabase/.temp/postgres-version`
- `supabase/.temp/project-ref`
- `supabase/.temp/rest-version`
- `supabase/.temp/storage-migration`
- `supabase/.temp/storage-version`
- `tests/admin-auth-origin.test.mjs`

Gitは既存の一部worktree内の `.next/dev/node_modules` に対して「ディレクトリが存在しない」という警告を出しました。これは今回の変更やWorker原因を示すものではありません。

## 再開時の注意

法務相談後の共通処理経路移行を優先し、その過程で問題が再現した場合に原因別の安全な診断を追加してください。この引き継ぎ作成時点では、同じ注文への再試行方法は確定していません。注文状態の直接リセットやmigrationによる再キューを行わず、再開時に既存の保護条件を満たす専用回復手段があるか確認してから判断してください。

## 権利台帳のeffective-A整合確認

- 対象環境は `amuhon-staging`。Supabase接続情報からPostgreSQL 17系の稼働を確認しました。
- `20261220121404_effective_a_availability` は既に適用済みでした。migration履歴のずれにより通常のCLI dry-runは停止したため、過去履歴のrepairや古いmigrationの再適用は行っていません。
- 許諾適格性を注文・Checkout・PDF Workerの共通ゲートで維持する `effective_a_license_guard` をSupabaseの単一migration適用機能で適用しました。Supabaseが登録したversionは `20261220123656` です。ローカルmigrationファイルもこの実登録versionに改名し、SQL内容は維持しました。
- 適用後の読み取り確認では、中心ゲートが `automaticApprovalEligible` を必須判定し、通常注文用の権利RPCがこのゲートを呼ぶことを確認しました。anonとauthenticatedから内部関数を直接実行できない状態も確認しました。
- 現在の権利台帳は全17,840作品、automatic/effective分類ともA 17,352、B 0、C 488でした。有効A候補17,352件のうち、現行の個別NGに一致した件数は0、存続権利に対する許諾根拠不足は0、NG・許諾条件適用後の利用可能件数は17,352でした。
- 実データを変更せずに代表ゲートを照会し、適格Aは許可、Cは拒否されました。B判定は現在0件のため、実データでのBサンプルはありません。判定条件は有効class Aを要求し、B/Cは失敗します。
- 共通方針の正式状態は `draft / unconfirmed` のままです。法務承認者や承認記録は作成・変更していません。権利承認の事実を捏造せず、利用可否の業務方針だけを正式承認状態から独立して扱っています。
- 使用可能な正式アーカイブは `C:\amuhon-staging-backups\A00B-20261202\formal-84-files.7z` に存在します。これは過去に認定された限定範囲の成果物で、Supabase環境全体やAuthログイン資格情報を完全復元するバックアップではありません。今回のmigrationは関数定義とmigration履歴だけを変更し、業務行は更新していません。migration内の失敗はトランザクションでrollbackされ、適用後に戻す必要が生じた場合は関数定義を前方修復する方針です。
- 実注文、決済、メール、Worker、Scheduler、本番環境は変更していません。
