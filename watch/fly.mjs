// What the watcher reads from Fly, with a read-only token of the organization (bin/watch-setup.sh).

const API = "https://api.machines.dev/v1";
const LONGEST = 20_000;

/** The API with `fetcher`. What fails throws an error whose message holds nothing that Fly said. */
export function fly({ fetcher = fetch, read, org = "personal" }) {
  const metrics = `https://api.fly.io/prometheus/${org}/api/v1`;

  async function ask(url, body) {
    if (!read) throw new Error("there is no token for Fly");
    const res = await fetcher(url, {
      method: body ? "POST" : "GET",
      headers: { authorization: read, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(LONGEST),
    });
    if (!res.ok) throw new Error(`Fly answered ${res.status}`);
    return res.json();
  }

  const samples = async (path) => {
    const { data } = await ask(`${metrics}/${path}`);
    if (!Array.isArray(data?.result)) throw new Error("Fly's metrics have another form");
    return data.result;
  };

  return {
    machines: async (app) => {
      const all = await ask(`${API}/apps/${app}/machines`);
      if (!Array.isArray(all) || all.length === 0) throw new Error(`Fly lists no machine of ${app}`);
      return all;
    },
    /** What Fly says about a managed postgres cluster: `{ status, plan, region, replicas, ... }`. */
    cluster: async (id) => {
      const { data } = await ask(`${API}/postgres/${id}`);
      if (!data?.status) throw new Error("Fly's answer about the cluster has another form");
      return data;
    },
    /** A cluster's backups: `[{ id, type, status, started_at, finished_at }]`. */
    backups: async (id) => {
      const { data } = await ask(`${API}/postgres/${id}/backups`);
      if (!Array.isArray(data)) throw new Error("Fly's list of backups has another form");
      return data;
    },
    releases: async (app, first = 5) => {
      const query = `query($app: String!, $first: Int!) {
        app(name: $app) { releases(first: $first) { nodes { version status createdAt } } } }`;
      const body = { query, variables: { app, first } };
      const nodes = (await ask("https://api.fly.io/graphql", body)).data?.app?.releases?.nodes;
      if (!nodes?.length) throw new Error(`Fly lists no release of ${app}`);
      return nodes;
    },
    /** The latest value of each series: `[{ metric, value }]`. */
    latest: async (query) => {
      const found = await samples(`query?${new URLSearchParams({ query })}`);
      if (found.length === 0) throw new Error("Fly has no metrics");
      return found.map(({ metric, value }) => ({ metric, value: Number(value[1]) }));
    },
    /** Each series between two times: `[{ metric, values: [[at, value]] }]`. */
    range: async (query, from, to, step) => {
      const params = { query, start: from / 1000, end: to / 1000, step };
      return (await samples(`query_range?${new URLSearchParams(params)}`)).map(({ metric, values }) => ({
        metric,
        values: values.map(([at, value]) => [at * 1000, Number(value)]),
      }));
    },
    /** The log lines after `next`, a page of up to 100, and where the page after starts. */
    logs: async (app, next) => {
      const from = next ? `?${new URLSearchParams({ next_token: next })}` : "";
      const { data, meta } = await ask(`https://api.fly.io/api/v1/apps/${app}/logs${from}`);
      if (!Array.isArray(data)) throw new Error("Fly's logs have another form");
      return { lines: data.map((d) => d.attributes), next: meta?.next_token || next };
    },
  };
}
