import { useState, type FormEvent } from "react";
import { Button, Dialog, Input, TextArea } from "ic-kit";
import {
  api,
  errorText,
  jsonRequest,
  projectPath,
  type Project,
  type Tag,
  type TreeNode,
} from "./api";
import { Failure } from "./shared";
import { targetPreview, translit, utmFields, type TreeIndex } from "./tree";

interface Props {
  project: Project;
  parent: TreeNode;
  index: TreeIndex;
  onClose: () => void;
  onSave: (p: Project) => void;
}
export default function BranchForm({
  project,
  parent,
  index,
  onClose,
  onSave,
}: Props) {
  const ancestors = index.path(parent);
  const existing = index.children.get(parent.id) || [];
  const ancestorKeys = new Set(ancestors.map((n) => n.key));
  const allFields = new Map(utmFields.map((field) => [field.key, field.label]));
  for (const item of project.tree)
    if (item.key && !allFields.has(item.key))
      allFields.set(item.key, item.field_label);
  for (const field of project.fields) allFields.set(field.key, field.label);
  for (const node of existing)
    if (node.key) allFields.set(node.key, node.field_label);
  const choices = [...allFields].filter(([key]) => !ancestorKeys.has(key));
  const [type, setType] = useState(
    existing[0]?.key || choices[0]?.[0] || "__custom",
  );
  const [customKey, setCustomKey] = useState("");
  const [customLabel, setCustomLabel] = useState("");
  const [raw, setRaw] = useState("");
  const [edits, setEdits] = useState<Map<string, string>>(() => new Map());
  const [showEdits, setShowEdits] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const key = (type === "__custom" ? customKey : type).trim();
  const label = (
    type === "__custom" ? customLabel : allFields.get(type) || type
  ).trim();
  const lines = [
    ...new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
  const values = lines.map((label) => ({
    label,
    value: (edits.get(label) ?? translit(label)).trim(),
  }));
  const known = new Set(
    existing.filter((n) => n.key === key).map((n) => n.value),
  );
  const disabled = new Set(
    index.nodes
      .filter((n) => n.parent_id === parent.id && n.archived && n.key === key)
      .map((n) => n.value),
  );
  const unique = new Map<string, Tag>();
  for (const tag of values)
    if (
      !known.has(tag.value) &&
      !disabled.has(tag.value) &&
      !unique.has(tag.value)
    )
      unique.set(tag.value, tag);
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (
      !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key) ||
      !label ||
      ancestorKeys.has(key)
    ) {
      setError("Введите название и уникальный для этой ветви ключ латиницей.");
      return;
    }
    if (
      values.some(
        (v) => !v.value || v.label.length > 128 || v.value.length > 128,
      )
    ) {
      setShowEdits(true);
      setError(
        "У каждого значения должна быть подпись и значение в ссылке длиной до 128 символов.",
      );
      return;
    }
    if (unique.size > 500) {
      setError("За один раз можно добавить до 500 значений.");
      return;
    }
    if (!unique.size) {
      setError(
        disabled.size && values.some((v) => disabled.has(v.value))
          ? "Эта метка уже есть в исключённой ветви. Верните её из раздела «Исключённые ветви»."
          : values.length
            ? "Все значения уже есть в этой ветви."
            : "Введите хотя бы одно значение.",
      );
      return;
    }
    setBusy(true);
    try {
      const result = await api<Project>(
        `${projectPath(project.id)}/tree`,
        jsonRequest("POST", {
          parent_id: parent.id,
          key,
          field_label: label,
          values: [...unique.values()],
        }),
      );
      onSave(result);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      width="md"
      className="tree-dialog"
      title="Добавить UTM-метку"
      subtitle={
        ancestors.length
          ? `Ветка «${ancestors.map((n) => n.label).join(" → ")}»`
          : "Первый уровень дерева"
      }
      icon={false}
      onClose={busy ? undefined : onClose}
    >
      <form className="branch-form" onSubmit={submit} noValidate>
        <label className="select-label">
          Тип метки
          <select
            value={type}
            onChange={(e) => {
              setType(e.target.value);
              setError("");
            }}
          >
            {choices.map(([key, label]) => (
              <option key={key} value={key}>
                {key} — {label}
              </option>
            ))}
            <option value="__custom">Свой параметр</option>
          </select>
        </label>
        {type === "__custom" && (
          <div className="custom-parameter">
            <Input
              label="Название параметра"
              placeholder="Например, площадка"
              maxLength={128}
              value={customLabel}
              onChange={(e) => setCustomLabel(e.target.value)}
              fullWidth
            />
            <Input
              label="Ключ в ссылке"
              placeholder="utm_location"
              maxLength={48}
              value={customKey}
              onChange={(e) => setCustomKey(e.target.value)}
              fullWidth
            />
          </div>
        )}
        <TextArea
          label="Значения"
          helperText="Введите одно значение или вставьте список, по одному на строку."
          placeholder={
            parent.parent_id === null ? "Арбат\nСокольники" : "Плакат\nСтойка"
          }
          rows={4}
          value={raw}
          onChange={(e) => {
            setRaw(e.target.value);
            setError("");
          }}
          fullWidth
        />
        {values.length > 0 && (
          <div className="technical-values">
            <button
              type="button"
              className="text-action"
              aria-expanded={showEdits}
              onClick={() => setShowEdits((v) => !v)}
            >
              {showEdits
                ? "Скрыть значения в ссылке"
                : "Проверить значения в ссылке"}{" "}
              ({values.length})
            </button>
            {showEdits && (
              <div className="technical-list">
                {values.map((tag) => (
                  <Input
                    key={tag.label}
                    label={tag.label}
                    value={edits.get(tag.label) ?? translit(tag.label)}
                    onChange={(e) =>
                      setEdits((prev) =>
                        new Map(prev).set(tag.label, e.target.value),
                      )
                    }
                    maxLength={128}
                    size="sm"
                    fullWidth
                  />
                ))}
              </div>
            )}
          </div>
        )}
        {values.length > 0 && key && (
          <details className="qr-url-detail branch-preview">
            <summary>Итоговая ссылка для первого значения</summary>
            <p>
              {targetPreview(
                project.target_url,
                Object.fromEntries([
                  ...ancestors
                    .filter((n) => n.key && n.value)
                    .map((n) => [n.key!, { label: n.label, value: n.value! }]),
                  [key, values[0]],
                ]),
              )}
            </p>
          </details>
        )}
        {values.length > unique.size && (
          <p className="tree-hint">
            Совпадающие или ранее добавленные значения будут пропущены.
          </p>
        )}
        {parent.parent_id !== null && !existing.length && (
          <p className="tree-hint">
            После добавления в архив этой ветви попадут QR-коды дочерних меток.
            Ранее напечатанный QR продолжит работать.
          </p>
        )}
        {error && <Failure text={error} />}
        <div className="dialog-buttons">
          <Button
            variant="text"
            color="neutral"
            disabled={busy}
            onClick={onClose}
          >
            Отмена
          </Button>
          <Button type="submit" loading={busy}>
            {unique.size > 1
              ? `Добавить значения (${unique.size})`
              : "Добавить значение"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
