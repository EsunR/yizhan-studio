-- Actual sqlite_schema from v1.0.0 (5e75954), without application data.
CREATE TABLE calls(run,stamp,stage,model,usage,usd REAL,estimated INTEGER,request_id);
CREATE TABLE cache(k TEXT PRIMARY KEY,data BLOB);
