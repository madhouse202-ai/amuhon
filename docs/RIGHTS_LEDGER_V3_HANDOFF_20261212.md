# 全作品権利台帳 v3・引継ぎ

更新日：2026-12-12

作業ブランチ：`codex/pdf-preview-fix-20261118`

保存時の開始コミット：`9a819602fb21bd4dbf34daec281e3ec0aaa0152a`

## 今回保存した範囲

この引継ぎ時点では、全作品権利台帳 v3 のローカル実装、管理画面、権利判定と公開対象の連携、共通判定基準の有効化ライフサイクル、migration、テストを保存対象とする。今回の作業ではデータベース、Auth、共通基準の有効状態、公開範囲を変更していない。

主なソース変更：

- `app/admin/rights-ledger/`、`app/api/admin/rights-ledger/`：日本語の権利台帳管理画面、検索・一覧API、エクスポートAPI、基準の有効化・無効化操作。
- `app/admin/page.tsx`：運営画面から権利台帳へのリンク。
- `lib/aozora-classification-runtime.ts`、`lib/aozora-commercial-rights.ts`、`lib/aozora-edition.ts`、`lib/aozora-rights-policy.ts`：公式CSVの作品集約、関係者情報を含む分類、技術状態と権利分類の分離、基準状態の判定。
- `app/api/works/route.ts`：公開作品IDを権利台帳の現在状態から取得し、承認済み公開範囲を適用。
- `data/aozora-rights-policy-v2.json`：有効化前の共通判定基準定義。
- `scripts/build-rights-ledger-v3.mjs`、`scripts/import-aozora-rights-ledger-v3.mjs`：Excel生成・台帳取込用スクリプト。
- `supabase/migrations/20261212000100_aozora_full_rights_ledger.sql`、`20261212000200_aozora_rights_policy_activation.sql`、`20261212000300_aozora_rights_policy_lifecycle_and_counts.sql`：全作品台帳、基準状態と公開範囲、基準ライフサイクル・件数確認のSQL。
- `tests/aozora-commercial-rights.test.mjs`、`tests/aozora-rights-policy.test.mjs`：分類・基準・公開APIのテスト。

## 現在の運用状態

- 共通判定基準は法務確認前の暫定状態。stagingでは `draft / unconfirmed` のまま維持し、今回も有効化していない。
- 前回の読み取り専用確認記録では、作品17,840件、A候補17,352件、B要確認0件、C利用不可488件、共通基準の有効化イベント0件だった。これは記録済みの確認時点の値であり、今回ライブ照会していない。
- A候補の機械判定は正式な権利承認や販売承認ではない。基準有効化、販売承認、サービス公開範囲は別の状態として扱う。
- 個別停止は自動判定より優先される想定で実装されている。過去に作成済みの注文や印刷データを自動削除する処理は含めない。
- staging／本番へのmigration適用、共通基準有効化、一般公開、本番決済、印刷発注は今回実施していない。今回の保存作業では環境状態を照会していないため、migration適用状況は別途確認する。

## 検証状況

次のコード確認が成功したと記録されている。今回の開発保存時には再実行していない。

- `npm run test:aozora-commercial-rights`：60件成功。
- `npx tsc --noEmit`：成功。
- 対象範囲のESLint：成功。
- `git diff --check`：成功。

未完了・未確認事項：

- Docker Engineが利用可能になった後、networkなし・ホストポートなし・tmpfsのPostgreSQL 17.12で、既存rights-scope prerequisiteとmigration 001〜003を適用して状態遷移を実動作検証した。
- 初回実行でイベント記録RPCの `RETURNING event_id INTO event_id` が列名とPL/pgSQL変数名の衝突で失敗した。同型の戻り値変数を3本のmigrationで `inserted_event_id` に変更し、修正版SQLでmigration一式と11項目の隔離試験が成功した。
- 検証項目：draft中は未承認、法務根拠欠落とpreview件数不一致の拒否、一括A承認、B/C対象外、個別停止による利用・公開阻止、再開、無効化、再有効化と履歴保持、後続catalog importのA自動承認、RPC権限、各イベントRPCのevent ID返却。
- テストに使ったA/B/C作品、承認・法務欄、停止・公開記録は合成データのみ。試験全体を `ROLLBACK` し、rollback後はdraft/unconfirmedの基準2件、policy event 0件、import 0件であることを確認した。一時コンテナは停止し、tmpfsのDBは破棄した。
- 試験用baselineはmigration 20261128000100と、20261121000100から必要な旧rights-table / manual-stop helper interfaceを隔離環境に再現したもの。Supabase全サービスや全migration chainの再現ではない。アプリのブラウザー操作・REST経由の管理画面試験は未実施。
- 003 migrationのstaging適用状況、管理者認証付きブラウザー操作、stagingでの実際の有効化操作は今回確認していない。
- 一時Supabaseブランチ作成は現在のプランでは利用不可と判定され、プラン変更は行っていない。
- 法務相談の完了や承認記録は作成していない。弁護士相談前のため、基準はdraftのままとする。

## 台帳・原本・資料の保存先

以下はGitに含めず、作業ツリー内で保全している。`.gitignore` にこの権利台帳用ディレクトリだけを追加し、Excelのロックファイル、生成Excel、原本CSV、中間データが誤ってコミットされないようにした。既存ファイルは削除・移動・上書きしていない。

- 完成版Excel：`outputs/rights-ledger-v3-20261212/編む本_全作品権利台帳_v3.xlsx`
- 判定基準一覧：`outputs/rights-ledger-v3-20261212/判定基準一覧_v3.md`
- 実装・検証報告：`outputs/rights-ledger-v3-20261212/実装・検証結果_v3.md`
- 翻訳・共著集計：`outputs/rights-ledger-v3-20261212/翻訳作品・共著作品集計_v3.md`
- 生成確認サマリー：`outputs/rights-ledger-v3-20261212/verification-summary.json`
- 青空文庫公式拡充版CSV原本：`.local-assets/rights-ledger-20261211/source/list_person_all_extended_utf8.csv`
- 同CSVの取得時ZIP：`.local-assets/rights-ledger-20261211/source/list_person_all_extended_utf8.zip`
- v3生成元・中間データ・検証スクリプト：`.local-assets/rights-ledger-v3-20261212/`
- v2以前の原本・中間データ：`.local-assets/rights-ledger-20261211/`、`.local-assets/rights-ledger-v2-20261212/` および対応する `outputs/` ディレクトリ。

デスクトップにはv3 Excel、公式CSV、基準一覧、検証報告のコピーが見つからなかった。上記ローカルファイルは存在するが、GitHubには保存されないため、このPCの作業ツリー外に別コピーがあるとは扱わない。

## 次回の再開手順

1. このブランチをチェックアウトし、Gitの状態と引継ぎ資料を確認する。
2. 上記のローカル成果物が存在することを確認する。Excelを再生成する必要がある場合だけ、コミット済みの生成スクリプトと保全済み公式CSV・中間データを使い、既存出力を上書きせず別名で生成する。
3. stagingではなく、network制限・データ隔離が確認できるPostgreSQL 17環境を用意する。migration 001〜003を適用し、有効化ライフサイクル、個別停止、追加作品の判定、ロールバックと公開範囲の分離を合成データで検証する。
4. 隔離試験後に差分とmigration適用対象をレビューする。stagingへの適用や共通基準の有効化は別途の明示承認と法務判断を待ち、テスト環境の都合でSupabase有料プランへ変更しない。

## ローカルのみの残存変更

保存対象外の既存変更は `tsconfig.json` と追跡済みの `supabase/.temp/cli-latest`。今回の権利台帳保存に不要なため、そのまま保全する。隔離試験の合成SQLは `tmp/rights-ledger-isolated-bootstrap-20261212.sql` と `tmp/rights-ledger-isolated-exercise-20261212.sql` にローカル保持している。Git管理外で、synthetic fixture専用のため共有環境へ接続して実行しない。`.local-assets/` と `outputs/` の権利台帳資料もGit外のローカル保全物として残す。
