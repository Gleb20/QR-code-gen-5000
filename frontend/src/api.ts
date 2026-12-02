export interface Field {
  key: string;
  label: string;
  options?: Tag[];
}
export interface Tag {
  label: string;
  value: string;
}
export type Tags = Record<string, Tag>;
export interface DraftCode {
  name: string;
  tags: Tags;
}
export interface QrCode extends DraftCode {
  id: string;
  filename: string;
  field_labels?: Record<string, string>;
  qr_url: string;
  target_url: string;
}
export interface ProjectSummary {
  id: string;
  name: string;
  target_url: string;
  created_at: string;
  qr_count: number;
  preview_status: "pending" | "ready";
  preview_url: string | null;
}
export interface TreeNode {
  id: string;
  parent_id: string | null;
  key: string | null;
  field_label: string;
  label: string;
  value: string | null;
  code_id: string | null;
  archived: boolean;
  active: boolean;
}
export interface Project extends ProjectSummary {
  tree: TreeNode[];
  fields: Field[];
  codes: QrCode[];
}
export const apiBase = (import.meta.env.VITE_API_BASE_URL || "/qr-api").replace(
  /\/+$/,
  "",
);
export const apiUrl = (path: string) => `${apiBase}${path}`;
export const projectPath = (id: string) =>
  `/projects/${encodeURIComponent(id)}`;
export const projectLink = (id: string) =>
  `#/projects/${encodeURIComponent(id)}`;
export function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Не удалось выполнить запрос. Попробуйте ещё раз.";
}
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(apiUrl(path), {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new Error(
      "Нет связи с сервером. Проверьте подключение и повторите попытку.",
    );
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const detail =
      typeof body.detail === "string"
        ? body.detail
        : Array.isArray(body.detail)
          ? body.detail.map((row: { msg: string }) => row.msg).join(". ")
          : "";
    throw new Error(detail || `Сервер вернул ошибку ${response.status}.`);
  }
  return response.json();
}
export const jsonRequest = (method: string, data: unknown): RequestInit => ({
  method,
  body: JSON.stringify(data),
});
export function newId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}
export function urlError(value: string) {
  try {
    const input = value.trim();
    if (
      !/^https?:\/\/[^/?#]/i.test(input) ||
      /[\s\\]/.test(input) ||
      input.length > 4000
    )
      return "Введите полный HTTP(S)-адрес без пробелов, до 4000 символов.";
    const url = new URL(input);
    if (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return "";
  } catch {
    /* Invalid URL */
  }
  return "Введите полный адрес сайта, начиная с https:// или http://.";
}
export function countLabel(
  n: number,
  labels: [string, string, string] = ["QR-код", "QR-кода", "QR-кодов"],
) {
  return `${n.toLocaleString("ru-RU")} ${labels[n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : n % 10 >= 2 && n % 10 <= 4 ? 1 : 2]}`;
}
export function displayUrl(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.host + (parsed.pathname === "/" ? "" : parsed.pathname);
  } catch {
    return url;
  }
}
