import { CommandFailedError, commandOutput } from "../process/command.ts";
import type {
  CommandResult,
  CommandRunner,
  CommandRunOptions,
} from "../process/command.ts";
import type {
  Host,
  HostCliCheck,
  Issue,
  IssueDependency,
  LabelDefinition,
  PullRequest,
  Repository,
  RepositorySetupHost,
  RepositoryTarget,
  SyncedComment,
} from "./types.ts";
import { originRepository } from "./origin.ts";
import type { FeedCreate, FeedUpdate } from "../feed/types.ts";
import { parseGitHubOpenPullRequests } from "./github-open-pulls.ts";

type RawIssue = Omit<Issue, "labels" | "author" | "comments" | "state"> & {
  labels: { name: string }[];
  author: { login: string };
  state: string;
  comments?: {
    author: { login: string };
    body: string;
    createdAt: string;
    url?: string;
  }[];
};
type RawPullRequest = Pick<PullRequest, "number" | "url" | "body"> & {
  isDraft: boolean;
  headRefName: string;
  // gh reports null for both once the head repository is deleted.
  headRepository: { name: string } | null;
  headRepositoryOwner: { login: string } | null;
  baseRefName: string;
  state: string;
};
type RawRepository = {
  nameWithOwner: string;
  defaultBranchRef: { name: string };
};
const issueFields = "number,title,body,labels,state,url,author,createdAt";
function parseJson(stdout: string, label: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}
const mapIssue = (raw: RawIssue): Issue => ({
  ...raw,
  labels: raw.labels.map((label) => label.name),
  author: raw.author.login,
  state: raw.state.toLowerCase() as Issue["state"],
  comments: (raw.comments ?? []).map((comment) => ({
    ...comment,
    author: comment.author.login,
  })),
});
type ApiIssue = Omit<RawIssue, "comments" | "body"> & {
  body: string | null;
  user: { login: string };
  html_url: string;
  created_at: string;
  pull_request?: unknown;
};
function mapApiIssues(stdout: string): Issue[] {
  return (parseJson(stdout, "gh api issues") as ApiIssue[][])
    .flat()
    .filter((raw) => !raw.pull_request)
    .map((raw) =>
      mapIssue({
        ...raw,
        // GitHub REST returns null for an empty description.
        body: raw.body ?? "",
        author: raw.user,
        comments: [],
        url: raw.html_url,
        createdAt: raw.created_at,
      }),
    );
}
const mapPullRequest = (raw: RawPullRequest): PullRequest => ({
  number: raw.number,
  url: raw.url,
  state: raw.state.toLowerCase() as PullRequest["state"],
  draft: raw.isDraft,
  body: raw.body,
  headRepository:
    raw.headRepository && raw.headRepositoryOwner
      ? `${raw.headRepositoryOwner.login}/${raw.headRepository.name}`
      : null,
  headBranch: raw.headRefName,
  baseBranch: raw.baseRefName,
});
type ApiPull = {
  number: number;
  html_url: string;
  state: string;
  merged_at: string | null;
  draft: boolean;
  body: string | null;
  head: { ref: string; repo: { full_name: string } | null };
  base: { ref: string };
  title?: string;
  user?: { login: string };
  created_at?: string;
};
const mapApiPull = (
  pr: ApiPull,
): PullRequest & { title: string; author: string; createdAt: string } => ({
  number: pr.number,
  title: pr.title ?? `Pull request #${pr.number}`,
  author: pr.user?.login ?? "",
  createdAt: pr.created_at ?? "",
  url: pr.html_url,
  state: pr.merged_at ? "merged" : pr.state === "open" ? "open" : "closed",
  draft: pr.draft,
  body: pr.body ?? "",
  headRepository: pr.head.repo?.full_name ?? null,
  headBranch: pr.head.ref,
  baseBranch: pr.base.ref,
});
const mapRepository = (raw: RawRepository): Repository => {
  const slash = raw.nameWithOwner.indexOf("/");
  return {
    owner: raw.nameWithOwner.slice(0, slash),
    repo: raw.nameWithOwner.slice(slash + 1),
    defaultBranch: raw.defaultBranchRef.name,
  };
};

export class GitHubHost implements Host, RepositorySetupHost {
  readonly displayName = "GitHub (gh)";
  private readonly runner: CommandRunner;
  private readonly repoRoot: string;
  constructor(options: { runner: CommandRunner; repoRoot: string }) {
    this.runner = options.runner;
    this.repoRoot = options.repoRoot;
  }
  private gh(args: string[], options: CommandRunOptions = {}) {
    return this.runner("gh", args, { ...options, cwd: this.repoRoot });
  }
  private async ghOk(args: string[], options?: CommandRunOptions) {
    const result = await this.gh(args, options);
    if (result.code !== 0) throw new CommandFailedError("gh", args, result);
    return result;
  }
  async checkCli(): Promise<HostCliCheck> {
    const fail = (label: string, result: CommandResult): HostCliCheck => ({
      ok: false,
      message: `${label} failed: ${commandOutput(result)}`,
    });
    const version = await this.gh(["--version"]);
    if (version.code !== 0) return fail("gh --version", version);
    // `gh auth status` and `gh api user` both need a user; App tokens have none.
    const user = await this.gh(["api", "user", "--jq", ".login"]);
    if (user.code === 0) {
      const login = user.stdout.trim();
      return { ok: true, message: `gh authenticated as ${login}`, login };
    }
    // Only GitHub App installation tokens may list installation repositories.
    const installation = await this.gh([
      "api",
      "installation/repositories",
      "--jq",
      ".total_count",
    ]);
    if (installation.code === 0)
      return {
        ok: true,
        message:
          "gh authenticated with a GitHub App installation token; trusted comment authors come from host.login and host.trustedAuthors",
      };
    return {
      ok: false,
      message: `No usable GitHub token: gh api user failed: ${commandOutput(user)}; gh api installation/repositories failed: ${commandOutput(installation)}. With a GitHub App installation token, trusted comment authors come only from host.login and host.trustedAuthors.`,
    };
  }
  async repository(): Promise<Repository> {
    const result = await this.ghOk([
      "repo",
      "view",
      "--json",
      "nameWithOwner,defaultBranchRef",
    ]);
    return mapRepository(
      parseJson(result.stdout, "gh repo view") as RawRepository,
    );
  }
  async listOpenIssues(): Promise<Issue[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=open&per_page=100",
    ]);
    return mapApiIssues(result.stdout);
  }

  async listIssuesSince(since?: string): Promise<Issue[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues?state=all&per_page=100" +
        (since ? `&since=${encodeURIComponent(since)}` : ""),
    ]);
    return mapApiIssues(result.stdout);
  }

  async listCommentsSince(since?: string): Promise<SyncedComment[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/issues/comments?per_page=100" +
        (since ? `&since=${encodeURIComponent(since)}` : ""),
    ]);
    const pages = parseJson(result.stdout, "gh api comments") as {
      issue_url: string;
      html_url: string;
      user: { login: string };
      body: string;
      created_at: string;
    }[][];
    return pages.flat().map((raw) => {
      const match = raw.issue_url.match(/\/issues\/(\d+)$/);
      if (!match) throw new Error("invalid comment");
      return {
        issue: Number(match[1]),
        url: raw.html_url,
        author: raw.user.login,
        body: raw.body,
        createdAt: raw.created_at,
      };
    });
  }

  async feedRepositoryUrl(): Promise<string> {
    const raw = parseJson(
      (await this.ghOk(["repo", "view", "--json", "url"])).stdout,
      "gh repo URL",
    ) as { url?: unknown };
    if (typeof raw.url !== "string") throw new Error("gh repo URL missing");
    return raw.url;
  }
  /** Feed-only REST detail; rejects PRs and pages stable comment identities. */
  async feedIssue(n: number) {
    const raw = parseJson(
      (await this.ghOk(["api", `repos/{owner}/{repo}/issues/${n}`])).stdout,
      "gh api issue",
    ) as ApiIssue;
    if (raw.pull_request) throw new Error(`Issue #${n} is a pull request`);
    if (raw.number !== n) throw new Error(`Issue #${n} has wrong id`);
    const pages = parseJson(
      (
        await this.ghOk([
          "api",
          "--paginate",
          "--slurp",
          `repos/{owner}/{repo}/issues/${n}/comments?per_page=100`,
        ])
      ).stdout,
      "gh api issue comments",
    ) as {
      id: number;
      html_url: string;
      user: { login: string };
      body: string;
      created_at: string;
    }[][];
    if (!Array.isArray(pages) || !pages.every(Array.isArray))
      throw new Error("Invalid comment pages");
    return {
      ...mapIssue({
        ...raw,
        body: raw.body ?? "",
        author: raw.user,
        url: raw.html_url,
        createdAt: raw.created_at,
        comments: [],
      }),
      comments: pages.flat().map((c) => ({
        id: String(c.id),
        url: c.html_url,
        author: c.user.login,
        body: c.body,
        createdAt: c.created_at,
      })),
    };
  }
  /** Feed-only all-state, paged proposal enumeration. */
  async feedPulls(): Promise<
    (PullRequest & { title: string; author: string; createdAt: string })[]
  > {
    const pages = parseJson(
      (
        await this.ghOk([
          "api",
          "--paginate",
          "--slurp",
          "repos/{owner}/{repo}/pulls?state=all&per_page=100",
        ])
      ).stdout,
      "gh api pulls",
    ) as ApiPull[][];
    if (!Array.isArray(pages) || !pages.every(Array.isArray))
      throw new Error("Invalid pull pages");
    return pages.flat().map(mapApiPull);
  }
  /** Feed-only PR discussion, submitted reviews and inline comments. */
  async feedPullComments(n: number) {
    type Raw = {
      id: number;
      html_url: string;
      user: { login: string };
      body: string | null;
      created_at: string;
    };
    async function pages(host: GitHubHost, endpoint: string): Promise<Raw[]> {
      const raw: unknown = parseJson(
        (await host.ghOk(["api", "--paginate", "--slurp", endpoint])).stdout,
        "gh api pull comments",
      );
      if (!Array.isArray(raw) || !raw.every(Array.isArray))
        throw new Error("Invalid Feed pull comment pages");
      return raw.flat() as Raw[];
    }
    const prefix = `repos/{owner}/{repo}/`;
    const endpoints = [
      ["discussion", `issues/${n}/comments?per_page=100`],
      ["review", `pulls/${n}/reviews?per_page=100`],
      ["inline", `pulls/${n}/comments?per_page=100`],
    ] as const;
    const comments: {
      id: string;
      category: "discussion" | "review" | "inline";
      author: string;
      body: string;
      createdAt: string;
      url?: string;
    }[] = [];
    for (const [category, endpoint] of endpoints) {
      for (const raw of await pages(this, `${prefix}${endpoint}`)) {
        if (
          !Number.isSafeInteger(raw.id) ||
          !raw.user?.login ||
          typeof raw.body !== "string"
        )
          throw new Error("Invalid Feed pull comment");
        if (category === "review" && !raw.body.trim()) continue;
        comments.push({
          id: String(raw.id),
          category,
          author: raw.user.login,
          body: raw.body,
          createdAt: raw.created_at,
          url: raw.html_url,
        });
      }
    }
    return comments;
  }
  private async feedWrite(
    method: "POST" | "PATCH",
    endpoint: string,
    data: object,
  ): Promise<unknown> {
    const result = await this.ghOk(
      ["api", "--method", method, endpoint, "--input", "-"],
      { stdin: JSON.stringify(data) },
    );
    return parseJson(result.stdout, `gh api ${method} ${endpoint}`);
  }
  async feedCreateIssue(title: string, body: string): Promise<Issue> {
    const raw = (await this.feedWrite("POST", "repos/{owner}/{repo}/issues", {
      title,
      body,
    })) as ApiIssue;
    if (
      !Number.isSafeInteger(raw.number) ||
      raw.number <= 0 ||
      raw.pull_request
    )
      throw new Error("gh api issue creation returned no issue ID");
    return mapIssue({
      ...raw,
      body: raw.body ?? "",
      author: raw.user,
      url: raw.html_url,
      createdAt: raw.created_at,
      comments: [],
    });
  }
  async feedCreateComment(n: number, body: string) {
    const raw = (await this.feedWrite(
      "POST",
      `repos/{owner}/{repo}/issues/${n}/comments`,
      { body },
    )) as {
      id?: number;
      html_url?: string;
      user?: { login: string };
      body?: string;
      created_at?: string;
    };
    if (
      !Number.isSafeInteger(raw.id) ||
      !raw.html_url ||
      !raw.user?.login ||
      !raw.created_at
    )
      throw new Error("gh api comment creation returned no stable identity");
    return {
      id: String(raw.id),
      url: raw.html_url,
      author: raw.user.login,
      body: raw.body ?? body,
      createdAt: raw.created_at,
    };
  }
  async feedUpdateComment(refId: string, body: string) {
    const match = /^(issue|inline):([1-9]\d*)$/.exec(refId);
    if (!match) throw new Error("Unsupported Feed comment update identity");
    const endpoint = match[1] === "issue" ? "issues" : "pulls";
    const raw = (await this.feedWrite(
      "PATCH",
      `repos/{owner}/{repo}/${endpoint}/comments/${match[2]}`,
      { body },
    )) as {
      id?: number;
      html_url?: string;
      user?: { login: string };
      body?: string;
      created_at?: string;
    };
    if (
      String(raw.id) !== match[2] ||
      !raw.html_url ||
      !raw.user?.login ||
      !raw.created_at
    )
      throw new Error("gh api comment update returned wrong identity");
    return {
      id: match[2],
      url: raw.html_url,
      author: raw.user.login,
      body: raw.body ?? body,
      createdAt: raw.created_at,
    };
  }
  async feedCreatePull(input: Extract<FeedCreate, { kind: "proposal" }>) {
    if (
      !/^[^/\s]+\/[^/\s]+$/.test(input.headRepository) ||
      !input.headBranch.trim()
    )
      throw new Error("Invalid Feed proposal head repository or branch");
    const head = `${input.headRepository.split("/")[0]}:${input.headBranch}`;
    const raw = (await this.feedWrite("POST", "repos/{owner}/{repo}/pulls", {
      title: input.title,
      body: input.body,
      head,
      base: input.baseBranch,
      draft: input.draft,
    })) as ApiPull;
    if (!Number.isSafeInteger(raw.number) || raw.number <= 0)
      throw new Error("gh api pull creation returned no PR ID");
    return mapApiPull(raw);
  }
  async feedUpdateIssue(n: number, change: FeedUpdate): Promise<Issue> {
    const raw = (await this.feedWrite(
      "PATCH",
      `repos/{owner}/{repo}/issues/${n}`,
      {
        ...(change.body !== undefined ? { body: change.body } : {}),
        ...(change.state !== undefined ? { state: change.state } : {}),
      },
    )) as ApiIssue;
    if (raw.number !== n || raw.pull_request)
      throw new Error("gh api issue update returned wrong ID");
    return mapIssue({
      ...raw,
      body: raw.body ?? "",
      author: raw.user,
      url: raw.html_url,
      createdAt: raw.created_at,
      comments: [],
    });
  }
  async feedUpdatePull(n: number, change: FeedUpdate) {
    if (change.draft === true || change.state === "merged")
      throw new Error("Unsupported Feed proposal lifecycle change");
    if (
      change.body === undefined &&
      change.state === undefined &&
      change.draft === undefined
    )
      throw new Error("Unsupported empty Feed proposal update");
    if (change.body !== undefined || change.state !== undefined)
      await this.feedWrite("PATCH", `repos/{owner}/{repo}/pulls/${n}`, {
        ...(change.body !== undefined ? { body: change.body } : {}),
        ...(change.state !== undefined ? { state: change.state } : {}),
      });
    if (change.draft === false) {
      const current = await this.feedPull(n);
      if (!current.draft) return current;
      await this.ghOk(["pr", "ready", String(n)]);
    }
    return this.feedPull(n);
  }
  async feedPull(
    n: number,
  ): Promise<
    PullRequest & { title: string; author: string; createdAt: string }
  > {
    const raw = parseJson(
      (await this.ghOk(["api", `repos/{owner}/{repo}/pulls/${n}`])).stdout,
      "gh api pull",
    ) as ApiPull;
    return mapApiPull(raw);
  }
  async viewIssue(n: number): Promise<Issue> {
    const result = await this.ghOk([
      "issue",
      "view",
      String(n),
      "--json",
      `${issueFields},comments`,
    ]);
    return mapIssue(parseJson(result.stdout, "gh issue view") as RawIssue);
  }
  async parentIssue(issue: Issue): Promise<number | undefined> {
    const repository = (url: string) => {
      try {
        const path = new URL(url).pathname.match(
          /^\/([^/]+)\/([^/]+)\/issues\/\d+$/,
        );
        return path ? `${path[1]}/${path[2]}`.toLowerCase() : undefined;
      } catch {
        return undefined;
      }
    };
    const ownRepository = repository(issue.url);
    if (!ownRepository) throw new Error("Issue URL is not an issue URL");
    const args = [
      "api",
      "--include",
      `repos/{owner}/{repo}/issues/${issue.number}/parent`,
    ];
    const result = await this.gh(args);
    const response = result.stdout.match(
      /^HTTP\/[\d.]+ (\d+)[^\n]*\n[\s\S]*?\r?\n\r?\n([\s\S]*)$/,
    );
    if (result.code !== 0) {
      if (
        result.code === 1 &&
        response?.[1] === "404" &&
        (
          parseJson(response[2]!, "gh api parent") as {
            message?: string;
          } | null
        )?.message === "No parent issue found"
      )
        return undefined;
      throw new CommandFailedError("gh", args, result);
    }
    if (!response)
      throw new Error("gh api parent returned an invalid HTTP response");
    const raw = parseJson(response[2]!, "gh api parent") as {
      number?: number;
      html_url?: string;
    } | null;
    const parentRepository =
      typeof raw?.html_url === "string" ? repository(raw.html_url) : undefined;
    if (
      !raw ||
      !Number.isSafeInteger(raw.number) ||
      raw.number! <= 0 ||
      !parentRepository
    )
      throw new Error("gh api parent returned an invalid parent");
    return ownRepository === parentRepository ? raw.number : undefined;
  }
  async listIssueDependencies(n: number): Promise<IssueDependency[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      `repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by?per_page=100`,
    ]);
    const pages = parseJson(result.stdout, "gh api dependencies");
    if (!Array.isArray(pages) || !pages.every(Array.isArray))
      throw new Error("gh api dependencies returned invalid pages");
    return pages.flat().map((raw) => {
      const path =
        typeof raw?.repository_url === "string"
          ? new URL(raw.repository_url).pathname.match(
              /\/repos\/([^/\s]+)\/([^/\s]+)$/,
            )
          : null;
      if (
        !Number.isSafeInteger(raw?.number) ||
        raw.number <= 0 ||
        (raw.state !== "open" && raw.state !== "closed") ||
        !path
      )
        throw new Error("gh api dependencies returned an invalid dependency");
      return {
        repository: `${path[1]}/${path[2]}`,
        number: raw.number,
        state: raw.state,
      };
    });
  }
  async addIssueDependency(n: number, blocker: number): Promise<void> {
    const result = await this.ghOk([
      "api",
      `repos/{owner}/{repo}/issues/${blocker}`,
    ]);
    const raw = parseJson(result.stdout, "gh api blocker") as {
      id?: number;
    } | null;
    if (
      !raw ||
      typeof raw.id !== "number" ||
      !Number.isSafeInteger(raw.id) ||
      raw.id <= 0
    )
      throw new Error(`Issue #${blocker} has no valid database id`);
    await this.ghOk([
      "api",
      "--method",
      "POST",
      `repos/{owner}/{repo}/issues/${n}/dependencies/blocked_by`,
      "-F",
      `issue_id=${raw.id}`,
    ]);
  }
  async listLabels(target?: RepositoryTarget): Promise<string[]> {
    const result = await this.ghOk([
      "label",
      "list",
      "--limit",
      "200",
      "--json",
      "name",
      ...(target ? ["--repo", target.slug] : []),
    ]);
    return (
      parseJson(result.stdout, "gh label list") as { name: string }[]
    ).map((label) => label.name);
  }
  async createLabel(
    first: LabelDefinition | RepositoryTarget,
    second?: LabelDefinition,
  ): Promise<void> {
    const label = second ?? (first as LabelDefinition);
    await this.ghOk([
      "label",
      "create",
      label.name,
      "--color",
      label.color.replace(/^#/, ""),
      "--description",
      label.description,
      ...(second ? ["--repo", (first as RepositoryTarget).slug] : []),
    ]);
  }
  async setLabels(n: number, add: string[], remove: string[]): Promise<void> {
    if (!add.length && !remove.length) return;
    await this.ghOk([
      "issue",
      "edit",
      String(n),
      ...(add.length ? ["--add-label", add.join(",")] : []),
      ...(remove.length ? ["--remove-label", remove.join(",")] : []),
    ]);
  }
  async commentIssue(n: number, body: string): Promise<string> {
    const result = await this.ghOk(
      [
        "api",
        "--method",
        "POST",
        `repos/{owner}/{repo}/issues/${n}/comments`,
        "--input",
        "-",
      ],
      { stdin: JSON.stringify({ body }) },
    );
    const raw = parseJson(result.stdout, "gh api comment") as {
      html_url?: unknown;
    } | null;
    if (typeof raw?.html_url !== "string" || !raw.html_url.trim())
      throw new Error("gh api comment returned no html_url");
    return raw.html_url;
  }
  async updatePullRequestBody(n: number, body: string): Promise<void> {
    await this.ghOk(["pr", "edit", String(n), "--body-file", "-"], {
      stdin: body,
    });
  }
  async pushRepository(): Promise<string> {
    return originRepository(this.runner, this.repoRoot);
  }
  async listOpenPullRequests(): Promise<PullRequest[]> {
    const result = await this.ghOk([
      "api",
      "--paginate",
      "--slurp",
      "repos/{owner}/{repo}/pulls?state=open&per_page=100",
    ]);
    return parseGitHubOpenPullRequests(result.stdout);
  }
  async listPullRequests(branch: string): Promise<PullRequest[]> {
    // --head cannot name a fork, so same-named branches from every fork appear.
    const result = await this.ghOk([
      "pr",
      "list",
      "--head",
      branch,
      "--state",
      "all",
      "--limit",
      "100",
      "--json",
      "number,url,state,isDraft,body,headRefName,headRepository,headRepositoryOwner,baseRefName",
    ]);
    return (parseJson(result.stdout, "gh pr list") as RawPullRequest[])
      .filter((entry) => entry.headRefName === branch)
      .map(mapPullRequest);
  }
  async getRepository(
    target: RepositoryTarget,
  ): Promise<{ publicUrl: string; gitRemoteUrl: string } | undefined> {
    const args = ["repo", "view", target.slug, "--json", "url,sshUrl"];
    const result = await this.gh(args);
    if (result.code !== 0) {
      if (
        /Could not resolve to a Repository|Not Found|repository not found/i.test(
          `${result.stderr}\n${result.stdout}`,
        )
      )
        return undefined;
      throw new CommandFailedError("gh", args, result);
    }
    const raw = parseJson(result.stdout, "gh repo view") as {
      url: string;
      sshUrl: string;
    };
    return { publicUrl: raw.url, gitRemoteUrl: raw.sshUrl };
  }
  async createPublicRepo(target: RepositoryTarget): Promise<void> {
    await this.ghOk(["repo", "create", target.slug, "--public"]);
  }
  async deleteRepo(target: RepositoryTarget): Promise<void> {
    await this.ghOk(["repo", "delete", target.slug, "--yes"]);
  }
  cloneCommand(target: RepositoryTarget): string {
    return `gh repo clone ${target.slug}`;
  }
  async createIssue(
    target: RepositoryTarget,
    issue: { title: string; body: string; labels: string[] },
  ): Promise<void> {
    await this.ghOk([
      "issue",
      "create",
      "--repo",
      target.slug,
      "--title",
      issue.title,
      "--body",
      issue.body,
      ...(issue.labels.length ? ["--label", issue.labels.join(",")] : []),
    ]);
  }
}
