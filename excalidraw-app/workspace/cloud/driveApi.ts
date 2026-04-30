import { getValidAccessToken } from "./googleAuth";

const DRIVE_API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";

export type DriveFile = {
  id: string;
  name: string;
  modifiedTime?: string;
};

const authHeaders = async (): Promise<Record<string, string>> => {
  const token = await getValidAccessToken();
  return { Authorization: `Bearer ${token}` };
};

const driveFetch = async (
  url: string,
  init: RequestInit = {},
): Promise<Response> => {
  const headers = {
    ...(init.headers as Record<string, string> | undefined),
    ...(await authHeaders()),
  };
  const response = await fetch(url, { ...init, headers });
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(
      `Drive API ${response.status}: ${text || response.statusText}`,
    );
  }
  return response;
};

const escapeQuery = (value: string): string => value.replace(/'/g, "\\'");

export const findFile = async ({
  name,
  parentId,
  mimeType,
}: {
  name: string;
  parentId?: string;
  mimeType?: string;
}): Promise<DriveFile | null> => {
  const clauses = [
    `name='${escapeQuery(name)}'`,
    "trashed=false",
    parentId && `'${escapeQuery(parentId)}' in parents`,
    mimeType && `mimeType='${escapeQuery(mimeType)}'`,
  ].filter(Boolean);
  const params = new URLSearchParams({
    q: clauses.join(" and "),
    fields: "files(id,name,modifiedTime)",
    pageSize: "1",
    spaces: "drive",
  });
  const response = await driveFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = (await response.json()) as { files?: DriveFile[] };
  return data.files?.[0] ?? null;
};

export const listChildren = async (parentId: string): Promise<DriveFile[]> => {
  const params = new URLSearchParams({
    q: `'${escapeQuery(parentId)}' in parents and trashed=false`,
    fields: "files(id,name,modifiedTime)",
    pageSize: "1000",
    spaces: "drive",
  });
  const response = await driveFetch(`${DRIVE_API}/files?${params.toString()}`);
  const data = (await response.json()) as { files?: DriveFile[] };
  return data.files ?? [];
};

export const ensureFolder = async (name: string): Promise<DriveFile> => {
  const existing = await findFile({ name, mimeType: FOLDER_MIME });
  if (existing) {
    return existing;
  }
  const response = await driveFetch(
    `${DRIVE_API}/files?fields=id,name,modifiedTime`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
    },
  );
  return response.json();
};

const buildMultipartBody = (
  metadata: Record<string, unknown>,
  content: string,
  contentType: string,
): { body: string; boundary: string } => {
  const boundary = `excalidraw_workspace_${Math.random()
    .toString(36)
    .slice(2)}`;
  const body = [
    `--${boundary}`,
    "Content-Type: application/json; charset=UTF-8",
    "",
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${contentType}`,
    "",
    content,
    `--${boundary}--`,
    "",
  ].join("\r\n");
  return { body, boundary };
};

export const upsertJsonFile = async ({
  name,
  parentId,
  content,
  existingId,
}: {
  name: string;
  parentId: string;
  content: unknown;
  existingId?: string;
}): Promise<DriveFile> => {
  const json = JSON.stringify(content);
  const metadata: Record<string, unknown> = existingId
    ? { name }
    : { name, parents: [parentId] };
  const { body, boundary } = buildMultipartBody(
    metadata,
    json,
    "application/json",
  );
  const url = existingId
    ? `${UPLOAD_API}/files/${encodeURIComponent(
        existingId,
      )}?uploadType=multipart&fields=id,name,modifiedTime`
    : `${UPLOAD_API}/files?uploadType=multipart&fields=id,name,modifiedTime`;
  const response = await driveFetch(url, {
    method: existingId ? "PATCH" : "POST",
    headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
    body,
  });
  return response.json();
};

export const fetchJsonFile = async <T>(fileId: string): Promise<T> => {
  const response = await driveFetch(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
  );
  return response.json();
};

export const deleteFile = async (fileId: string): Promise<void> => {
  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: "DELETE",
  });
};
