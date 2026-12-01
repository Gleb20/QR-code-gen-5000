import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "ic-kit/styles.css";
import "./styles.css";
import Catalog from "./Catalog";
import { Create, Quick } from "./Create";
import ProjectEditor from "./ProjectEditor";
import { icon } from "./shared";

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const navigate = () => {
      setHash(location.hash);
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", navigate);
    return () => window.removeEventListener("hashchange", navigate);
  }, []);
  const [route, id, section] = hash.replace(/^#\/?/, "").split("/");
  const content = !route ? (
    <Catalog />
  ) : route === "new" ? (
    <Create />
  ) : route === "quick" ? (
    <Quick />
  ) : route === "projects" && id && /^[\w-]+$/.test(id) ? (
    <ProjectEditor key={id} id={id} section={section || "codes"} />
  ) : (
    <div className="panel stack">
      <h1>Страница не найдена</h1>
      <a href="#/">Открыть каталог проектов</a>
    </div>
  );
  return (
    <>
      <a
        href="#main"
        className="skip"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("main")?.focus();
        }}
      >
        Перейти к содержимому
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <a href="#/" className="wordmark">
            <span className="wordmark-icon" aria-hidden="true">
              {icon("System Devices/QrCode", 22)}
            </span>
            QR-мастерская
          </a>
          <nav aria-label="Главная навигация">
            <a
              href="#/"
              aria-current={
                !route || route === "new" || route === "projects"
                  ? "page"
                  : undefined
              }
            >
              Проекты
            </a>
            <a
              href="#/quick"
              aria-current={route === "quick" ? "page" : undefined}
            >
              Быстрый QR
            </a>
          </nav>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {content}
      </main>
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
