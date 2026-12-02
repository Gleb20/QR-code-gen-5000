import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "vite";

// Exercise the editor's TypeScript directly with its normal Vite URL configuration.
const result = await build({
  root: fileURLToPath(new URL("../", import.meta.url)),
  configFile: false,
  logLevel: "silent",
  build: {
    write: false,
    minify: false,
    lib: { entry: "src/tree.ts", formats: ["es"], fileName: "tree" },
  },
});
const { code } = (Array.isArray(result) ? result[0] : result).output.find(
  (chunk) => chunk.type === "chunk" && chunk.isEntry,
);
const { makeIndex, targetPreview, translit } = await import(
  "data:text/javascript;base64," + Buffer.from(code).toString("base64")
);

test("each source has only its own active children, and archived printed QR files are still addressable", () => {
  const node = (id, parent_id, label, active = true) => ({
    id,
    parent_id,
    label,
    active,
    code_id: `qr-${id}`,
  });
  const tree = [
    node("root", null, "Без меток"),
    node("a", "root", "Арбат"),
    node("a1", "a", "Плакат"),
    node("a2", "a", "Стойка", false),
    node("b", "root", "Сокол"),
    node("b1", "b", "Плакат"),
  ];
  const codes = tree.map((n) => ({ id: n.code_id, name: n.label }));
  const index = makeIndex({ tree, codes });
  assert.equal(index.root.id, "root");
  assert.deepEqual(
    index.children.get("a").map((n) => n.id),
    ["a1"],
  );
  assert.deepEqual(
    index.children.get("b").map((n) => n.id),
    ["b1"],
  );
  assert.deepEqual(
    index.path(index.byId.get("b1")).map((n) => n.id),
    ["b", "b1"],
  );
  assert.equal(index.byCode.get("qr-a2").name, "Стойка");
});

test("branch preview replaces the selected keys and keeps repeated and escaped destination parameters and the fragment", () => {
  assert.equal(
    targetPreview(
      "https://example.org/a?x=a%20b&utm_source=old&x=two&utm_source=stale#map",
      {
        utm_source: { label: "Сокольники", value: translit("Сокольники") },
        utm_content: { label: "Первый", value: "p & q" },
      },
    ),
    "https://example.org/a?x=a%20b&x=two&utm_source=sokolniki&utm_content=p+%26+q#map",
  );
});
