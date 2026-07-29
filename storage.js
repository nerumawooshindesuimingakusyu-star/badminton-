// ブラウザの localStorage を使った保存。この端末・このブラウザだけにデータが残る。
const STORAGE_KEY = "badminton_tournament_v1";

export function loadState(defaultStateFn) {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultStateFn();
    const parsed = JSON.parse(raw);
    if (!isValidBackup(parsed)) return defaultStateFn();
    if (!parsed.courts) parsed.courts = [];
    return parsed;
  } catch (e) {
    return defaultStateFn();
  }
}

export function saveState(state) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (e) {
    return false;
  }
}

export function isValidBackup(obj) {
  return Boolean(obj && typeof obj === "object" && obj.categories && typeof obj.categories === "object" && obj.players && typeof obj.players === "object");
}

// 現在のデータをJSONファイルとしてダウンロードする(バックアップ・端末間の引っ越し用)
export function exportStateToFile(state, filename) {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename || "badminton_tournament_backup.json";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

// バックアップファイル(JSON)を読み込んでオブジェクトとして返す
export function importStateFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!isValidBackup(parsed)) { reject(new Error("invalid backup file")); return; }
        resolve(parsed);
      } catch (e) {
        reject(e);
      }
    };
    reader.onerror = () => reject(reader.error || new Error("read error"));
    reader.readAsText(file);
  });
}
