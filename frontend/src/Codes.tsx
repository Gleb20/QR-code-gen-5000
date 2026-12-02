import { useMemo, useState, type FormEvent } from "react";
import { Button, Checkbox, Dialog, Input } from "ic-kit";
import {
  api,
  countLabel,
  errorText,
  jsonRequest,
  projectLink,
  projectPath,
  type Project,
  type QrCode,
  type TreeNode,
} from "./api";
import { Failure, icon } from "./shared";
import { archiveUrl, codeUrl, makeIndex } from "./tree";
import BranchForm from "./BranchForm";
import { FileLinks, QrPreview, SelectedArchive } from "./CodeFiles";
import "./tree.css";

function ManageNode({
  project,
  node,
  onClose,
  onSave,
}: {
  project: Project;
  node: TreeNode;
  onClose: () => void;
  onSave: (p: Project) => void;
}) {
  const [name, setName] = useState(node.label);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(body: { label?: string; archived?: boolean }) {
    setBusy(true);
    setError("");
    try {
      onSave(
        await api<Project>(
          `${projectPath(project.id)}/tree/${encodeURIComponent(node.id)}`,
          jsonRequest("PATCH", body),
        ),
      );
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }
  function rename(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      setError("Введите название метки.");
      return;
    }
    void change({ label: name.trim() });
  }
  return (
    <Dialog
      open
      className="tree-dialog"
      title="Настройки метки"
      width="sm"
      icon={false}
      onClose={busy ? undefined : onClose}
    >
      <form className="branch-form" onSubmit={rename}>
        <Input
          label="Название"
          fullWidth
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={128}
        />
        <div className="qr-url-label">
          Значение в ссылке
          <code>
            {node.key}={node.value}
          </code>
        </div>
        {error && <Failure text={error} />}
        <div>
          <Button
            type="submit"
            disabled={name.trim() === node.label}
            loading={busy && !confirm}
          >
            Сохранить название
          </Button>
        </div>
      </form>
      <a
        className="stats-link"
        href={`${projectLink(project.id)}/stats/${node.id}`}
        onClick={onClose}
      >
        Посмотреть переходы
      </a>
      <div className="archive-action">
        {confirm ? (
          <>
            <p>
              Ветка и вложенные метки исчезнут из активного дерева и общего
              архива. Ранее напечатанные QR продолжат работать.
            </p>
            <div className="dialog-buttons">
              <Button
                size="sm"
                variant="text"
                color="neutral"
                onClick={() => setConfirm(false)}
              >
                Отмена
              </Button>
              <Button
                size="sm"
                color="error"
                loading={busy}
                onClick={() => change({ archived: true })}
              >
                Подтвердить исключение
              </Button>
            </div>
          </>
        ) : (
          <Button
            color="neutral"
            variant="text"
            size="sm"
            onClick={() => setConfirm(true)}
          >
            Исключить ветку
          </Button>
        )}
      </div>
    </Dialog>
  );
}

export default function Codes({
  project,
  updated,
}: {
  project: Project;
  updated: (p: Project) => void;
}) {
  const index = useMemo(() => makeIndex(project), [project]);
  const root = index.root;
  const [open, setOpen] = useState<Set<string>>(
    () =>
      new Set(
        (project.tree || [])
          .filter((n) => n.parent_id === root?.id)
          .slice(0, 1)
          .map((n) => n.id),
      ),
  );
  const [add, setAdd] = useState<TreeNode | null>(null);
  const [edit, setEdit] = useState<TreeNode | null>(null);
  const [preview, setPreview] = useState<{
    code: QrCode;
    title: string;
  } | null>(null);
  const [selection, setSelection] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const [restoring, setRestoring] = useState("");
  if (!root)
    return (
      <section className="panel">
        <Failure text="Дерево проекта пока недоступно. Обновите страницу для повторной загрузки." />
      </section>
    );
  const baseId = root.code_id;
  const base = baseId ? index.byCode.get(baseId) : undefined;
  const currentIds = index.nodes
    .filter(
      (n) =>
        n.active &&
        n.code_id &&
        (n.id === root.id || !index.children.has(n.id)),
    )
    .map((n) => n.code_id!);
  const validIds = currentIds.filter((id) => selected.has(id));
  const rootChildren = index.children.get(root.id) || [];
  const archived = index.nodes.filter(
    (n) => n.archived && n.parent_id && index.byId.get(n.parent_id)?.active,
  );
  const hiddenCodeIds = new Set(project.codes.map((c) => c.id));
  for (const id of currentIds) hiddenCodeIds.delete(id);
  const needle = query.trim().toLocaleLowerCase("ru");
  const searchMatches = new Set<string>();
  if (needle)
    for (const n of index.nodes) {
      if (!n.active) continue;
      const match =
        `${n.label} ${n.value || ""} ${n.key || ""} ${n.field_label || ""}`
          .toLocaleLowerCase("ru")
          .includes(needle);
      if (match) {
        searchMatches.add(n.id);
        for (const parent of index.path(n)) searchMatches.add(parent.id);
      }
    }
  const checkbox = (code: QrCode) =>
    selection && (
      <Checkbox
        aria-label={`Выбрать ${code.name}`}
        checked={selected.has(code.id)}
        onChange={(e) => {
          const check = e.target.checked;
          setSelected((prev) => {
            const next = new Set(prev);
            if (check) next.add(code.id);
            else next.delete(code.id);
            return next;
          });
        }}
      />
    );
  const thumb = (code: QrCode, title: string, big = false) => (
    <button
      type="button"
      className={`qr-thumb${big ? " base-thumb" : ""}`}
      aria-label={`Увеличить QR — ${title}`}
      onClick={() => setPreview({ code, title })}
    >
      <img
        src={codeUrl(project.id, code.id, "svg", true)}
        width={big ? 116 : 48}
        height={big ? 116 : 48}
        loading={big ? "eager" : "lazy"}
        alt=""
      />
    </button>
  );
  function done(p: Project, message: string) {
    updated(p);
    setNotice(message);
    setFailure("");
    setEdit(null);
    setAdd(null);
  }
  async function restore(node: TreeNode) {
    setRestoring(node.id);
    setFailure("");
    try {
      const p = await api<Project>(
        `${projectPath(project.id)}/tree/${encodeURIComponent(node.id)}`,
        jsonRequest("PATCH", { archived: false }),
      );
      setOpen(
        (prev) => new Set([...prev, ...index.path(node).map((n) => n.id)]),
      );
      done(p, "Ветка возвращена в дерево.");
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setRestoring("");
    }
  }
  function renderNode(
    node: TreeNode,
    depth: number,
    showAll = false,
  ): React.ReactNode {
    if (needle && !showAll && !searchMatches.has(node.id)) return null;
    const children = index.children.get(node.id) || [];
    const branch = children.length > 0;
    const expanded = !!needle || open.has(node.id);
    const code =
      node.code_id && !branch ? index.byCode.get(node.code_id) : undefined;
    const match =
      !!needle &&
      `${node.label} ${node.value || ""} ${node.key || ""} ${node.field_label || ""}`
        .toLowerCase()
        .includes(needle);
    function toggle() {
      setOpen((prev) => {
        const next = new Set(prev);
        if (next.has(node.id)) next.delete(node.id);
        else next.add(node.id);
        return next;
      });
    }
    return (
      <li
        key={node.id}
        className="tree-node"
        style={{ "--branch-depth": Math.min(depth, 4) } as React.CSSProperties}
      >
        <div className="tree-item">
          <div className="tree-ident">
            {code && checkbox(code)}
            {branch ? (
              <button
                className="node-symbol"
                aria-label={`${expanded ? "Свернуть" : "Развернуть"} ${node.label}`}
                aria-expanded={expanded}
                onClick={toggle}
              >
                {icon(
                  expanded
                    ? "Arrows & Directions/CaretDown"
                    : "Arrows & Directions/CaretRight",
                  20,
                )}
              </button>
            ) : code ? (
              thumb(code, node.label)
            ) : null}
            <div className="node-label">
              {branch ? (
                <button
                  className="node-title"
                  aria-expanded={expanded}
                  onClick={toggle}
                >
                  {node.label}
                </button>
              ) : (
                <strong>{node.label}</strong>
              )}
              <span
                className="node-key"
                title={`${node.field_label}: ${node.value}`}
              >
                {node.key}
                <span>=</span>
                {node.value}
              </span>
            </div>
          </div>
          <div className="node-controls">
            {code && <FileLinks projectId={project.id} code={code} />}{" "}
            {branch && (
              <a
                className="file-link"
                href={archiveUrl(project.id, node.id)}
                download
                aria-label={`Скачать ZIP ветви ${node.label}`}
              >
                {icon("System Devices/DownloadSimple", 15)} ZIP ветви
              </a>
            )}
            <button
              className="node-add"
              onClick={() => setAdd(node)}
              aria-label={`Добавить метку в ${node.label}`}
              title="Добавить вложенную метку"
            >
              {icon("Math & Finances/Plus", 17)}
              <span>Вложить</span>
            </button>
            <button
              type="button"
              className="node-more"
              title="Настройки метки"
              aria-label={`Настройки метки ${node.label}`}
              onClick={() => setEdit(node)}
            >
              <span aria-hidden="true">···</span>
            </button>
          </div>
        </div>
        {expanded && branch && (
          <ul className="tree-children">
            {children.map((n) => renderNode(n, depth + 1, showAll || match))}
          </ul>
        )}
      </li>
    );
  }
  return (
    <div className="tree-workspace">
      {base && (
        <section className="panel base-card">
          {thumb(base, "Базовый QR", true)}
          <div className="base-copy">
            <h2>Базовый QR</h2>
            <p>Ведёт на целевую ссылку без дополнительных UTM-меток.</p>
            <div className="base-links">
              {checkbox(base)}
              <FileLinks projectId={project.id} code={base} large />
              <a
                className="stats-link"
                href={`${projectLink(project.id)}/stats/${root.id}`}
              >
                Переходы
              </a>
            </div>
          </div>
        </section>
      )}
      <section className="panel tree-panel">
        <div className="tree-heading">
          <div>
            <h2>UTM метки</h2>
            <p>У каждой конечной метки свой QR-код.</p>
          </div>
          <Button
            size="md"
            startIcon={icon("Math & Finances/Plus", 16)}
            onClick={() => setAdd(root)}
          >
            {rootChildren.length ? "Добавить метку" : "Добавить UTM Source"}
          </Button>
        </div>
        {!!rootChildren.length && (
          <div className="tree-toolbar">
            <Input
              type="search"
              size="sm"
              aria-label="Поиск по дереву"
              placeholder="Найти метку"
              startIcon={icon("System Devices/MagnifyingGlass", 16)}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="tree-toolbar-actions">
              <Button
                variant="text"
                color="neutral"
                size="sm"
                onClick={() => {
                  setSelection(!selection);
                  setSelected(new Set());
                }}
              >
                {selection ? "Отменить выбор" : "Выбрать QR"}
              </Button>
              <a className="link-button" href={archiveUrl(project.id)} download>
                {icon("System Devices/DownloadSimple", 16)}Скачать всё (ZIP)
              </a>
            </div>
          </div>
        )}
        {notice && (
          <p className="tree-status" role="status">
            {notice}
          </p>
        )}
        {failure && <Failure text={failure} />}
        {selection && (
          <div className="selection-bar">
            <Checkbox
              label="Выбрать все QR"
              checked={
                !!currentIds.length && validIds.length === currentIds.length
              }
              indeterminate={
                !!validIds.length && validIds.length < currentIds.length
              }
              onChange={(e) =>
                setSelected(e.target.checked ? new Set(currentIds) : new Set())
              }
            />
            <SelectedArchive
              key={validIds.join(",")}
              projectId={project.id}
              name={project.name}
              ids={validIds}
            />
          </div>
        )}
        {!rootChildren.length ? (
          <div className="tree-empty">
            <span className="tree-empty-icon">{icon("Design/Stack", 25)}</span>
            <div>
              <h3>Добавьте первый источник</h3>
              <p>
                Например, площадку или канал. Внутри источника можно добавить
                свои размещения и креативы.
              </p>
            </div>
          </div>
        ) : needle && !rootChildren.some((n) => searchMatches.has(n.id)) ? (
          <p className="tree-hint">
            Подходящих меток нет.{" "}
            <button className="text-action" onClick={() => setQuery("")}>
              Сбросить поиск
            </button>
          </p>
        ) : (
          <ul className="branch-tree">
            {rootChildren.map((n) => renderNode(n, 0))}
          </ul>
        )}
        {!rootChildren.length && base && (
          <a className="empty-zip" href={archiveUrl(project.id)} download>
            Скачать всё (ZIP)
          </a>
        )}
        {!!archived.length && (
          <details className="legacy-qr">
            <summary>Исключённые ветви ({archived.length})</summary>
            <ul>
              {archived.map((n) => (
                <li key={n.id}>
                  <span>
                    {index
                      .path(n)
                      .map((p) => p.label)
                      .join(" → ")}
                  </span>
                  <Button
                    variant="text"
                    size="sm"
                    loading={restoring === n.id}
                    onClick={() => restore(n)}
                  >
                    Вернуть
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
        {hiddenCodeIds.size > 0 && (
          <details className="legacy-qr">
            <summary>Ранее выпущенные QR ({hiddenCodeIds.size})</summary>
            <p>
              Эти коды продолжают работать. Текущий архив содержит базовый QR и
              конечные метки.
            </p>
            <ul>
              {project.codes
                .filter((c) => hiddenCodeIds.has(c.id))
                .map((c) => (
                  <li key={c.id}>
                    <button
                      className="text-action"
                      onClick={() => setPreview({ code: c, title: c.name })}
                    >
                      {c.name}
                    </button>
                    <FileLinks projectId={project.id} code={c} />
                  </li>
                ))}
            </ul>
          </details>
        )}
      </section>
      {add && (
        <BranchForm
          key={add.id}
          project={project}
          index={index}
          parent={add}
          onClose={() => setAdd(null)}
          onSave={(p) => {
            setOpen(
              (prev) => new Set([...prev, ...index.path(add).map((n) => n.id)]),
            );
            setQuery("");
            done(p, "Метки добавлены.");
          }}
        />
      )}
      {edit && (
        <ManageNode
          key={edit.id}
          project={project}
          node={edit}
          onClose={() => setEdit(null)}
          onSave={(p) => done(p, "Изменения сохранены.")}
        />
      )}
      {preview && (
        <QrPreview
          projectId={project.id}
          code={preview.code}
          title={preview.title}
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  );
}
