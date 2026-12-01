import { useState } from "react";
import { Alert, Button, Icon, Spinner } from "ic-kit";

export const icon = (path: string, size = 18) => (
  <Icon path={path} size={size} />
);
export function Failure({ text, retry }: { text: string; retry?: () => void }) {
  return (
    <Alert
      type="error"
      variant="tonal"
      description={text}
      role="alert"
      actionLabel={retry ? "Повторить" : undefined}
      onAction={retry}
    />
  );
}
export function Loading({ text = "Загрузка…" }: { text?: string }) {
  return (
    <div className="loading" role="status">
      <Spinner aria-label={text} />
      {text}
    </div>
  );
}
export function CopyLink({
  url,
  label = "Скопировать ссылку",
}: {
  url: string;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setManual(false);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      setManual(true);
    }
  }
  return (
    <div className="copy-link">
      <Button
        size="sm"
        variant="outlined"
        color="neutral"
        startIcon={icon("Office & Editing/CopySimple")}
        onClick={copy}
      >
        {copied ? "Ссылка скопирована" : label}
      </Button>
      {manual && (
        <label>
          Скопируйте ссылку
          <input
            className="copy-input"
            readOnly
            value={url}
            onFocus={(e) => e.currentTarget.select()}
            autoFocus
          />
        </label>
      )}
    </div>
  );
}
