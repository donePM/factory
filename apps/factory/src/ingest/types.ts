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
};

export type FetchResult = { items: IngestItem[]; cursor: string | null };
