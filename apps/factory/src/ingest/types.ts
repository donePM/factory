/** One external item, normalized for the upsert; raw keeps the payload as it came. */
export type IngestItem = {
  externalId: string;
  url: string;
  kind: 'issue' | 'story' | 'task' | 'dependabot_pr' | 'pr';
  title: string;
  body: string;
  labels: string[];
  assignees: string[];
  status: string;
  closed: boolean;
  createdAt: string;
  updatedAt: string;
  raw: unknown;
  /** Written by someone without write access to the repo (GitHub issues only). */
  untrusted?: boolean;
};

export type FetchResult = { items: IngestItem[]; cursor: string | null };
