import { useMemo, useState, type FormEvent, type ReactNode } from "react";
import {
  Button,
  Checkbox,
  Chip,
  IconButton,
  Input,
  Pagination,
  TextArea,
} from "ic-kit";
import {
  newId,
  countLabel,
  errorText,
  fieldSignature,
  type DraftCode,
  type Field,
  type QrCode,
  type Tag,
  type Tags,
} from "./api";
import { Failure, icon } from "./shared";

export const defaultFields: Field[] = [
  { key: "utm_source", label: "Локация" },
  { key: "utm_medium", label: "Размещение" },
  { key: "utm_content", label: "Креатив" },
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
function translit(text: string) {
  return [...text.toLowerCase()]
    .map((char) => letters[char] ?? char)
    .join("")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9._~-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
interface Option extends Tag {
  id: string;
  custom: boolean;
}
interface DraftField extends Field {
  id: string;
  options: Option[];
}
function id() {
  return newId();
}
const emptyOption = (): Option => ({
  id: id(),
  label: "",
  value: "",
  custom: false,
});
function initialize(fields: Field[], codes: QrCode[]): DraftField[] {
  return fields.map((field) => {
    const known = new Map<string, Tag>();
    if (field.options) {
      for (const tag of field.options) known.set(tag.value, tag);
    } else {
      for (const code of codes) {
        const tag = code.tags[field.key];
        if (tag) known.set(tag.value, tag);
      }
    }
    return {
      ...field,
      id: id(),
      options: known.size
        ? [...known.values()].map((tag) => ({
            ...tag,
            id: id(),
            custom: tag.value !== translit(tag.label),
          }))
        : [emptyOption()],
    };
  });
}
function targetPreview(value: string, tags: Tags) {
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
function BulkValues({
  field,
  onAdd,
}: {
  field: DraftField;
  onAdd: (values: Option[]) => void;
}) {
  const [text, setText] = useState("");
  const [opened, setOpened] = useState(false);
  const [invalid, setInvalid] = useState("");
  function insert() {
    const known = new Set(field.options.map((o) => o.label));
    const items: Option[] = [];
    for (const line of text.split(/\r?\n/)) {
      const label = line.trim();
      if (label.length > 128) {
        setInvalid("Одно значение может содержать до 128 символов.");
        return;
      }
      if (label && !known.has(label)) {
        known.add(label);
        items.push({
          id: id(),
          label,
          value: translit(label).slice(0, 128),
          custom: false,
        });
      }
    }
    if (
      field.options.filter((o) => o.label || o.value).length + items.length >
      500
    ) {
      setInvalid("В одном поле можно сохранить до 500 значений.");
      return;
    }
    onAdd(items);
    setText("");
    setInvalid("");
    setOpened(false);
  }
  return (
    <div>
      {opened ? (
        <div className="bulk-entry">
          <TextArea
            fullWidth
            label="По одному значению на строку"
            rows={4}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setInvalid("");
            }}
          />
          {invalid && <p className="inline-error">{invalid}</p>}
          <div className="row">
            <Button size="sm" disabled={!text.trim()} onClick={insert}>
              Добавить из списка
            </Button>
            <Button
              size="sm"
              color="neutral"
              variant="text"
              onClick={() => setOpened(false)}
            >
              Отмена
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          color="neutral"
          variant="text"
          onClick={() => setOpened(true)}
        >
          Вставить список
        </Button>
      )}
    </div>
  );
}
function makeVariants(
  fields: DraftField[],
  existing: QrCode[],
  plainName: string,
) {
  const keys = new Set<string>();
  const active: { key: string; options: Tag[] }[] = [];
  for (const field of fields) {
    const key = field.key.trim();
    if (!field.label.trim() || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(key))
      return {
        problem:
          "Задайте каждому полю название и ключ ссылки латиницей. Ключ должен начинаться с буквы.",
        rows: [],
      };
    if (keys.has(key))
      return { problem: `Ключ «${key}» указан у нескольких полей.`, rows: [] };
    keys.add(key);
    const options = new Map<string, Tag>();
    for (const entry of field.options) {
      const label = entry.label.trim(),
        value = entry.value.trim();
      if (!label && !value) continue;
      if (!label || !value)
        return {
          problem: `В поле «${field.label}» заполните подпись и значение для ссылки.`,
          rows: [],
        };
      if (!options.has(value)) options.set(value, { label, value });
    }
    if (options.size) active.push({ key, options: [...options.values()] });
  }
  if (active.reduce((count, field) => count * field.options.length, 1) > 2000)
    return {
      problem:
        "Больше 2 000 сочетаний. Разделите значения на несколько наборов.",
      rows: [],
    };
  let variants: DraftCode[] = [{ name: "", tags: {} }];
  for (const field of active)
    variants = variants.flatMap((row) =>
      field.options.map((tag) => ({
        name: row.name ? `${row.name} · ${tag.label}` : tag.label,
        tags: { ...row.tags, [field.key]: tag },
      })),
    );
  const seen = new Set(existing.map((code) => fieldSignature(code.tags)));
  return {
    problem: "",
    rows: variants.map((row) => ({
      ...row,
      name: (row.name || plainName.trim() || "Без меток").slice(0, 180),
      signature: fieldSignature(row.tags),
      exists: seen.has(fieldSignature(row.tags)),
    })),
  };
}
export interface Generation {
  fields: Field[];
  codes: DraftCode[];
}
interface Props {
  initialFields: Field[];
  existing: QrCode[];
  name: string;
  target: string;
  isNew?: boolean;
  children?: ReactNode;
  onSave: (data: Generation) => Promise<void>;
  validate?: () => boolean;
}
export default function Generator({
  initialFields,
  existing,
  name,
  target,
  isNew,
  children,
  onSave,
  validate,
}: Props) {
  const [fields, setFields] = useState(() =>
    initialize(initialFields, existing),
  );
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const result = useMemo(
    () => makeVariants(fields, existing, name),
    [fields, existing, name],
  );
  const rows = result.rows;
  const candidates = rows.filter((row) => !row.exists);
  const selected = candidates.filter((row) => !excluded.has(row.signature));
  const activePage = Math.min(page, Math.max(1, Math.ceil(rows.length / 12)));
  const pageRows = rows.slice((activePage - 1) * 12, activePage * 12);
  function updateField(key: string, patch: Partial<DraftField>) {
    setFields((items) =>
      items.map((field) => (field.id === key ? { ...field, ...patch } : field)),
    );
    setPage(1);
  }
  function updateOption(
    field: DraftField,
    key: string,
    patch: Partial<Option>,
  ) {
    updateField(field.id, {
      options: field.options.map((opt) =>
        opt.id === key ? { ...opt, ...patch } : opt,
      ),
    });
  }
  function toggle(signature: string) {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(signature)) next.delete(signature);
      else next.add(signature);
      return next;
    });
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (validate && !validate()) return;
    if (result.problem || selected.length > 500) {
      setError(
        result.problem || "За один раз можно выпустить до 500 QR-кодов.",
      );
      return;
    }
    setBusy(true);
    try {
      await onSave({
        fields: fields.map(({ key, label, options }) => ({
          key: key.trim(),
          label: label.trim(),
          options: [
            ...new Map(
              options
                .filter((o) => o.label.trim() && o.value.trim())
                .map((o) => [
                  o.value.trim(),
                  { label: o.label.trim(), value: o.value.trim() },
                ]),
            ).values(),
          ],
        })),
        codes: selected.map(({ name, tags }) => ({ name, tags })),
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="composer stack" onSubmit={save} noValidate>
      {children}
      <section className="panel stack">
        <div className="section-heading">
          <div>
            <h2>Параметры размещения</h2>
            <p className="muted">
              Каждое сочетание значений получит отдельный QR-код. Пустое поле
              можно пропустить.
            </p>
          </div>
        </div>
        {fields.map((field, index) => (
          <div className="field-block" key={field.id}>
            <div className="field-head">
              <span className="field-index" aria-hidden="true">
                {(index + 1).toString().padStart(2, "0")}
              </span>
              <div>
                <h3>{field.label || "Новое поле"}</h3>
                <span className="mono">{field.key || "Ключ ссылки"}</span>
              </div>
              <details className="field-settings">
                <summary>Настроить</summary>
                <div className="setting-content">
                  <Input
                    label="Название поля"
                    maxLength={128}
                    value={field.label}
                    onChange={(e) =>
                      updateField(field.id, { label: e.target.value })
                    }
                    fullWidth
                  />
                  <Input
                    label="Ключ в ссылке"
                    maxLength={48}
                    value={field.key}
                    onChange={(e) =>
                      updateField(field.id, { key: e.target.value })
                    }
                    fullWidth
                  />
                  <Button
                    size="sm"
                    variant="text"
                    color="error"
                    onClick={() =>
                      setFields((items) =>
                        items.filter((item) => item.id !== field.id),
                      )
                    }
                  >
                    Убрать поле
                  </Button>
                </div>
              </details>
            </div>
            <div className="options">
              {field.options.map((option, i) => (
                <div className="option-row" key={option.id}>
                  <Input
                    size="sm"
                    label={i === 0 ? "Значение" : ""}
                    aria-labelledby={undefined}
                    aria-label={`${field.label}, значение ${i + 1}`}
                    placeholder={
                      field.key === "utm_source"
                        ? "Арбат"
                        : field.key === "utm_medium"
                          ? "Стойка"
                          : field.key === "utm_content"
                            ? "Плакат"
                            : "Название"
                    }
                    value={option.label}
                    maxLength={128}
                    onChange={(e) =>
                      updateOption(field, option.id, {
                        label: e.target.value,
                        ...(!option.custom
                          ? { value: translit(e.target.value).slice(0, 128) }
                          : {}),
                      })
                    }
                    fullWidth
                  />
                  <Input
                    size="sm"
                    label={i === 0 ? "В ссылке" : ""}
                    aria-labelledby={undefined}
                    aria-label={`${field.label}, значение в ссылке ${i + 1}`}
                    placeholder="Авто"
                    value={option.value}
                    maxLength={128}
                    onChange={(e) =>
                      updateOption(field, option.id, {
                        value: e.target.value,
                        custom: !!e.target.value,
                      })
                    }
                    fullWidth
                  />
                  <IconButton
                    variant="text"
                    color="neutral"
                    size="sm"
                    aria-label={`Удалить значение ${i + 1} поля ${field.label}`}
                    icon={icon("Office & Editing/TrashSimple")}
                    onClick={() =>
                      updateField(field.id, {
                        options:
                          field.options.length === 1
                            ? [emptyOption()]
                            : field.options.filter(
                                (row) => row.id !== option.id,
                              ),
                      })
                    }
                  />
                </div>
              ))}
            </div>
            <div className="field-actions">
              <Button
                size="sm"
                variant="text"
                disabled={field.options.length >= 500}
                startIcon={icon("Math & Finances/Plus", 14)}
                onClick={() =>
                  updateField(field.id, {
                    options: [...field.options, emptyOption()],
                  })
                }
              >
                Добавить значение
              </Button>
              <BulkValues
                field={field}
                onAdd={(entries) => {
                  const filled = field.options.filter(
                    (o) => o.label || o.value,
                  );
                  const options = [...filled, ...entries];
                  updateField(field.id, {
                    options: options.length ? options : [emptyOption()],
                  });
                }}
              />
            </div>
          </div>
        ))}
        {fields.length < 24 && (
          <div>
            <Button
              variant="outlined"
              color="neutral"
              startIcon={icon("Math & Finances/Plus")}
              onClick={() => {
                let i = 1;
                while (fields.some((f) => f.key === `utm_extra_${i}`)) i++;
                setFields([
                  ...fields,
                  {
                    key: `utm_extra_${i}`,
                    label: "Своё поле",
                    id: id(),
                    options: [emptyOption()],
                  },
                ]);
              }}
            >
              Добавить поле
            </Button>
          </div>
        )}
      </section>
      <section className="panel stack">
        <div className="section-heading">
          <div>
            <h2>Предпросмотр</h2>
            <p className="muted">
              Выберите сочетания для выпуска. Уже созданные коды отмечены в
              списке.
            </p>
          </div>
        </div>
        {result.problem ? (
          <p className="inline-error">{result.problem}</p>
        ) : (
          <>
            <div className="row spread">
              <Checkbox
                label="Выбрать все новые"
                checked={
                  !!candidates.length && selected.length === candidates.length
                }
                indeterminate={
                  !!selected.length && selected.length < candidates.length
                }
                disabled={!candidates.length}
                onChange={(e) =>
                  setExcluded(
                    e.target.checked
                      ? new Set()
                      : new Set(candidates.map((row) => row.signature)),
                  )
                }
              />
              <span className="muted">
                Выбрано {selected.length} из {candidates.length}
              </span>
            </div>
            <ul className="preview-list">
              {pageRows.map((row) => (
                <li key={row.signature}>
                  <Checkbox
                    aria-label={`Выпустить ${row.name}`}
                    checked={!row.exists && !excluded.has(row.signature)}
                    disabled={row.exists}
                    onChange={() => toggle(row.signature)}
                    label={row.name}
                  />
                  {row.exists ? (
                    <Chip size="sm" color="neutral">
                      Уже создан
                    </Chip>
                  ) : (
                    <details className="url-details preview-url">
                      <summary>Итоговая ссылка</summary>
                      <span className="mono">
                        {targetPreview(target, row.tags) ||
                          "Сначала введите целевую ссылку."}
                      </span>
                    </details>
                  )}
                </li>
              ))}
            </ul>
            {rows.length > 12 && (
              <Pagination
                page={activePage}
                count={Math.ceil(rows.length / 12)}
                onChange={setPage}
              />
            )}
          </>
        )}
        {selected.length > 500 && (
          <p className="inline-error">
            Выберите до 500 сочетаний за один раз. Остальные можно выпустить
            позже.
          </p>
        )}
      </section>
      {error && <Failure text={error} />}
      <div className="form-actions">
        <Button
          type="submit"
          size="lg"
          loading={busy}
          disabled={!!result.problem || selected.length > 500}
        >
          {isNew
            ? selected.length
              ? `Создать проект и ${countLabel(selected.length)}`
              : "Создать проект"
            : selected.length
              ? `Выпустить ${countLabel(selected.length)}`
              : "Сохранить параметры"}
        </Button>
      </div>
    </form>
  );
}
