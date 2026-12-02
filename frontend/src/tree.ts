import {
  apiUrl,
  projectPath,
  type Project,
  type TreeNode,
  type Tags,
} from "./api";

export const utmFields = [
  { key: "utm_source", label: "Источник" },
  { key: "utm_medium", label: "Канал" },
  { key: "utm_campaign", label: "Кампания" },
  { key: "utm_content", label: "Креатив" },
  { key: "utm_term", label: "Ключевое слово" },
];
const letters: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "yo",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};
export function translit(label: string) {
  return [...label.toLowerCase()]
    .map((char) => letters[char] ?? char)
    .join("")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9._~-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 128);
}
export function makeIndex(project: Project) {
  const nodes = project.tree || [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const children = new Map<string, TreeNode[]>();
  for (const node of nodes)
    if (node.parent_id && node.active) {
      const siblings = children.get(node.parent_id) || [];
      siblings.push(node);
      children.set(node.parent_id, siblings);
    }
  const byCode = new Map(project.codes.map((code) => [code.id, code]));
  const root = nodes.find((node) => node.parent_id === null);
  function path(node: TreeNode) {
    const result: TreeNode[] = [];
    let current: TreeNode | undefined = node;
    while (current?.parent_id) {
      result.unshift(current);
      current = byId.get(current.parent_id);
    }
    return result;
  }
  return { nodes, byId, children, byCode, root, path };
}
export type TreeIndex = ReturnType<typeof makeIndex>;
export const codeUrl = (
  projectId: string,
  codeId: string,
  format: "svg" | "png",
  inline = false,
) =>
  apiUrl(
    `${projectPath(projectId)}/codes/${encodeURIComponent(codeId)}.${format}${inline ? "?inline=true" : ""}`,
  );
export const archiveUrl = (projectId: string, nodeId?: string) =>
  apiUrl(
    `${projectPath(projectId)}/archive.zip${nodeId ? `?node_id=${encodeURIComponent(nodeId)}` : ""}`,
  );

export function targetPreview(value: string, tags: Tags) {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol)) return "";
    if (!Object.keys(tags).length) return url.href;
    const keep = url.search
      .slice(1)
      .split("&")
      .filter(
        (pair) =>
          pair &&
          !Object.prototype.hasOwnProperty.call(
            tags,
            Array.from(new URLSearchParams(pair).keys())[0],
          ),
      );
    const encode = (text: string) =>
      encodeURIComponent(text)
        .replace(/%20/g, "+")
        .replace(
          /[!'()*]/g,
          (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase(),
        );
    keep.push(
      ...Object.entries(tags).map(
        ([key, t]) => `${encode(key)}=${encode(t.value)}`,
      ),
    );
    url.search = keep.join("&");
    return url.href;
  } catch {
    return "";
  }
}
