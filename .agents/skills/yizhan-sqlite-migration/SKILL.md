---
name: yizhan-sqlite-migration
description: 为译站（yizhan-studio）创建或审查 SQLite 增量迁移。修改持久化表、字段、索引、约束，或需要随升级一次性回填历史数据时使用，包括功能开发中隐含的结构变更。普通查询、日常数据写入和只读排查无需使用。
---

# 译站 SQLite 迁移

以下路径和命令均相对仓库根目录。先读 `backend/server/schema.js` 和 `backend/server/migrations.js`，确认当前步骤、引擎约定及工作区已有改动。

## 选定目标库

| 迁移数组 | 文件及内容 | 检查读写入口 |
| --- | --- | --- |
| `studioMigrations` | 每个工作区的 `studio.sqlite3`，任务与投稿 | `backend/server/db.js`、`queue.js` |
| `userMigrations` | 全局 `users.sqlite3`，用户、会话、加密设置 | `backend/server/accounts.js`，包括只读的 `readApiKey` |
| `ledgerMigrations` | 各视频工作目录的 `.api.sqlite3`，费用与音频缓存 | `backend/server/ledger.js` |

用户库和已启用工作区的任务库在启动时迁移，费用库在打开时迁移。各库的版本和事务独立。涉及多个库时分别追加步骤，允许其中一个库先升级、另一个稍后重试。新建独立的持久化数据库时，定义从 1 开始的迁移数组，通过 `openDatabase(file, steps, options)` 接入。不要把临时任务锁当作业务库。

## 编写变更

1. 在 `backend/server/schema.js` 对应数组末尾追加 `{ version: N, up(db) { … } }`。读取该数组末项，取其版本号加一并写成整数常量。版本从 1 连续递增，与应用版本、其他库无关。合并分支时重新核对编号。保留已发布步骤及其依赖的辅助函数行为，修正历史问题时追加新步骤。
2. 空库会从头执行全部步骤，已有库只执行缺少的步骤。把新字段放在新增步骤中，保留旧版建表语句、`checkLegacy` 所需的历史列和旧版 SQL 样本。不要在构造函数、路由或启动脚本另写一套补列逻辑。
3. `up(db)` 使用同步的 `node:sqlite` API。引擎持有写锁，负责备份、事务、`PRAGMA user_version`、完整性和外键检查。步骤中不要自行开关事务、写版本号、关闭外键或运行 `VACUUM`。遇到异常直接抛出。不要使用异步任务、网络调用或不可随事务回滚的文件操作。
4. 明确旧行如何处理、未来写入需要什么默认值。加非空列时为存量行提供合理值。加唯一约束前检查重复记录，无法按业务规则合并时给出可诊断的错误。重建表时显式映射列，核对主键、外键、索引、触发器和被引用关系，尤其保留投稿去重约束的语义。
5. 同步检查读写 SQL 和返回给界面的字段。重点搜索 `INSERT ... VALUES` 中省略列名的写法（如 `sessions`、`calls`、`cache`），受影响的语句改用显式列名。检查 `SELECT *` 是否暴露新增的私密字段。

例如，当任务库末项为 2 且需求是记录可选的说话人时，追加以下数组元素。此例允许旧任务的说话人为空。

```js
{
  version: 3,
  up(db) {
    db.exec('ALTER TABLE tasks ADD COLUMN speaker TEXT');
  },
},
```

## 验证升级

在 `backend/test/migrations.test.js` 复用临时目录和文件型数据库，按受影响的库补充断言。用合成数据，避免开发服务自动迁移真实 `data/`。需要启动服务做集成测试时，将 `YIZHAN_HOME` 指向隔离的临时目录。

- **新建和增量**。空库走完整数组，验证最终结构与写入行为，确认没有空库备份。用 `openDatabase(file, steps.slice(0, -1))` 构造上一版，写入代表性记录，关闭后用完整数组重开。若一次追加多步，切到变更前的版本，并覆盖中间版本升级。
- **跨版本和备份**。任务库、费用库沿用 `backend/test/fixtures/v1.0.0-{studio,ledger}.sql` 的无版本样本。核对旧字段、关联关系和新增值。新增列会改变 `SELECT *` 的结果，按旧列投影比较并单独断言新列，保留对旧备份的原样校验。确认已有库生成一份升级前快照，重复打开不再备份或回填。
- **失败回滚**。在测试专用的步骤数组副本末尾追加 `version: steps.length + 1` 的故障步骤并抛错。重新打开原文件，检查结构、数据和版本号均回到升级前，备份可读，移除故障步骤后重试成功。复用已有覆盖，避免为相同路径重复造例。

从仓库根目录运行相关验证，记录未能执行的项目及原因。

```sh
node --test backend/test/migrations.test.js
npm test
npm run lint
npm run build
```

交付时说明各库的版本变化、历史数据处理方式和测试结果。若升级需要额外磁盘空间、停机操作或手动处理不兼容数据，同步更新 `README.md` 中的升级说明。
