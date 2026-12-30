# 译站项目约定

用户要求通过译站转译视频、下载成片、处理 B 站投稿或配置 CLI 接入时，先读取并遵循 [yizhan-video](skills/yizhan-video/SKILL.md)。该 Skill 使用同目录的 `config.json`。开发、调试或讨论这些功能本身不代表用户授权实际转录或发布。

变更 SQLite 表、字段、索引、约束或编写升级时的一次性数据回填前，先阅读并遵循 [yizhan-sqlite-migration](.agents/skills/yizhan-sqlite-migration/SKILL.md)。功能开发中发现需要调整持久化结构时也适用。
