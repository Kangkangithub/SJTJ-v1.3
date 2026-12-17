/**
 * sqlite3 兼容层
 * 优先使用原生 sqlite3；无法加载原生模块的环境（如 Android nodejs-mobile）
 * 或显式设置 SQLITE_ENGINE=wasm 时，自动切换为 sql.js（WebAssembly SQLite）。
 * 对外保持 node-sqlite3 的 Database API：run / get / all / close / serialize / parallelize。
 */
const fs = require('fs');
const path = require('path');

function loadNative() {
  if (process.env.SQLITE_ENGINE === 'wasm') return null;
  try {
    const sqlite3 = require('sqlite3');
    if (sqlite3 && typeof sqlite3.Database === 'function') return sqlite3.verbose();
  } catch (e) { /* 原生模块不可用，切换 wasm */ }
  return null;
}

const native = loadNative();
module.exports = native || createWasmCompat();

function createWasmCompat() {
  const initSqlJs = require('sql.js');
  const wasmDir = path.dirname(require.resolve('sql.js'));
  let sqlPromise = null;

  function getSQL() {
    if (!sqlPromise) {
      sqlPromise = initSqlJs({ locateFile: (file) => path.join(wasmDir, file) });
    }
    return sqlPromise;
  }

  // 同一数据库文件共享一份内存数据库（多个句柄不会各自覆盖文件）
  const shared = new Map();

  function persist(entry) {
    if (!entry || !entry.key) return;
    try {
      const data = Buffer.from(entry.db.export());
      const tmp = entry.key + '.tmp';
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, entry.key);
    } catch (e) {
      console.error('[sqlite-compat] 写入数据库文件失败:', e.message);
    }
  }

  function schedulePersist(entry) {
    if (!entry || !entry.key) return;
    if (entry.timer) return;
    entry.timer = setTimeout(() => {
      entry.timer = null;
      persist(entry);
    }, 100);
    if (entry.timer.unref) entry.timer.unref();
  }

  let exitBound = false;
  function bindExitFlush() {
    if (exitBound) return;
    exitBound = true;
    process.once('exit', () => {
      for (const entry of shared.values()) {
        if (entry.timer) { clearTimeout(entry.timer); entry.timer = null; }
        persist(entry);
      }
    });
  }

  function splitArgs(args) {
    let cb = null;
    const rest = Array.prototype.slice.call(args);
    if (rest.length && typeof rest[rest.length - 1] === 'function') cb = rest.pop();
    let params;
    if (rest.length === 1) {
      const p = rest[0];
      if (Array.isArray(p)) params = p;
      else if (p && typeof p === 'object') params = p;
      else if (p !== undefined && p !== null) params = [p];
    } else if (rest.length > 1) {
      params = rest;
    }
    return { params, cb };
  }

  class Database {
    constructor(filename, callback) {
      this.filename = filename || ':memory:';
      this._memory = !filename || filename === ':memory:';
      this._queue = [];
      this._ready = false;
      this._error = null;
      this._entry = null;

      getSQL().then((SQL) => {
        const key = this._memory ? null : path.resolve(filename);
        let entry = key ? shared.get(key) : null;
        if (!entry) {
          let data;
          if (key && fs.existsSync(key)) {
            try { data = new Uint8Array(fs.readFileSync(key)); } catch (e) { data = undefined; }
          }
          const db = new SQL.Database(data);
          entry = { SQL, db, key, timer: null };
          if (key) { shared.set(key, entry); bindExitFlush(); }
        }
        this._entry = entry;
        this._ready = true;
        const q = this._queue; this._queue = [];
        for (const fn of q) fn();
        if (typeof callback === 'function') callback(null);
      }).catch((err) => {
        this._error = err || new Error('sql.js 初始化失败');
        if (typeof callback === 'function') callback(this._error);
      });
    }

    _run(fn) {
      if (this._ready) return fn();
      if (this._error) return null;
      this._queue.push(fn);
      return null;
    }

    run(sql, ...args) {
      const { params, cb } = splitArgs(args);
      return this._run(() => {
        try {
          const db = this._entry.db;
          if (params !== undefined) db.run(sql, params); else db.run(sql);
          let changes = 0;
          try { changes = db.getRowsModified(); } catch (e) { changes = 0; }
          let lastID = 0;
          if (/^\s*(insert|replace)\b/i.test(sql)) {
            try {
              const r = db.exec('SELECT last_insert_rowid() AS id');
              if (r && r[0] && r[0].values && r[0].values[0]) lastID = r[0].values[0][0];
            } catch (e) { /* ignore */ }
          }
          if (!this._memory) schedulePersist(this._entry);
          if (typeof cb === 'function') cb.call({ lastID, changes }, null);
        } catch (err) {
          if (typeof cb === 'function') cb.call({ lastID: 0, changes: 0 }, err);
        }
      });
    }

    get(sql, ...args) {
      const { params, cb } = splitArgs(args);
      return this._run(() => {
        let row;
        try {
          const db = this._entry.db;
          const stmt = db.prepare(sql);
          try {
            if (params !== undefined) stmt.bind(params);
            if (stmt.step()) row = stmt.getAsObject();
          } finally { stmt.free(); }
          if (typeof cb === 'function') cb(null, row);
        } catch (err) {
          if (typeof cb === 'function') cb(err);
        }
      });
    }

    all(sql, ...args) {
      const { params, cb } = splitArgs(args);
      return this._run(() => {
        const rows = [];
        try {
          const db = this._entry.db;
          const stmt = db.prepare(sql);
          try {
            if (params !== undefined) stmt.bind(params);
            while (stmt.step()) rows.push(stmt.getAsObject());
          } finally { stmt.free(); }
          if (typeof cb === 'function') cb(null, rows);
        } catch (err) {
          if (typeof cb === 'function') cb(err);
        }
      });
    }

    exec(sql, cb) {
      return this._run(() => {
        try {
          const db = this._entry.db;
          // sql.js 的 exec 可以一次执行多条 SQL；run 只适合单条语句。
          db.exec(sql);
          if (!this._memory) schedulePersist(this._entry);
          if (typeof cb === 'function') cb(null);
        } catch (err) {
          if (typeof cb === 'function') cb(err);
        }
      });
    }

    serialize(fn) { if (typeof fn === 'function') fn(); return this; }
    parallelize(fn) { if (typeof fn === 'function') fn(); return this; }

    close(cb) {
      return this._run(() => {
        try {
          if (this._entry && this._entry.key) {
            if (this._entry.timer) { clearTimeout(this._entry.timer); this._entry.timer = null; }
            persist(this._entry);
          }
          if (typeof cb === 'function') cb(null);
        } catch (err) {
          if (typeof cb === 'function') cb(err);
        }
      });
    }
  }

  const api = { Database, verbose: () => api };
  return api;
}
