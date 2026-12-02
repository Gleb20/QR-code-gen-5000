import { useState } from "react";
import { apiUrl, type ProjectSummary } from "./api";

export default function ProjectCover({
  project,
  thumbnail = false,
}: {
  project: ProjectSummary;
  thumbnail?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState("");
  const shade =
    [...project.id].reduce((code, char) => code + char.charCodeAt(0), 0) % 5;
  const src = project.preview_url ? apiUrl(project.preview_url) : "";
  const hasImage = src && failedUrl !== src;
  return (
    <span
      className={
        "project-cover cover-" + shade + (thumbnail ? " thumbnail" : "")
      }
    >
      <span className="cover-art">
        {hasImage ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            onError={() => setFailedUrl(src)}
          />
        ) : (
          !thumbnail && (
            <strong className="fallback-title">{project.name}</strong>
          )
        )}
      </span>
      {!thumbnail && hasImage && (
        <strong className="cover-caption">{project.name}</strong>
      )}
    </span>
  );
}
