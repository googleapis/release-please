// Copyright 2021 Google LLC
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//      http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

import {ChangelogSection} from './changelog-notes';
import {Scm, ScmRelease, ScmTag} from './scm';
import {Version, VersionsMap} from './version';
import {
  Commit,
  parseConventionalCommits,
  removePullRequestOverrides,
} from './commit';
import {PullRequest} from './pull-request';
import {logger as defaultLogger, Logger} from './util/logger';
import {CommitSplit} from './util/commit-split';
import {TagName} from './util/tag-name';
import {Repository} from './repository';
import {BranchName} from './util/branch-name';
import {PullRequestTitle} from './util/pull-request-title';
import {ReleasePullRequest} from './release-pull-request';
import {
  buildStrategy,
  ReleaseType,
  VersioningStrategyType,
  buildPlugin,
  ChangelogNotesType,
} from './factory';
import {Release} from './release';
import {Strategy, BumpReleaseOptions} from './strategy';
import {MergeOptions, Merge} from './plugins/merge';
import {ReleasePleaseManifest} from './updaters/release-please-manifest';
import {
  DuplicateReleaseError,
  FileNotFoundError,
  ConfigurationError,
} from './errors';
import {ManifestPlugin} from './plugin';
import {
  PullRequestOverflowHandler,
  FilePullRequestOverflowHandler,
} from './util/pull-request-overflow-handler';
import {signoffCommitMessage} from './util/signoff-commit-message';
import {CommitExclude} from './util/commit-exclude';

type ExtraGenericFile = {
  type: 'generic';
  path: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
type ExtraJsonFile = {
  type: 'json';
  path: string;
  jsonpath: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
type ExtraYamlFile = {
  type: 'yaml';
  path: string;
  jsonpath: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
type ExtraXmlFile = {
  type: 'xml';
  path: string;
  xpath: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
type ExtraPomFile = {
  type: 'pom';
  path: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
type ExtraTomlFile = {
  type: 'toml';
  path: string;
  jsonpath: string;
  glob?: boolean;
  component?: string;
  template?: string;
  bumpDependents?: boolean;
};
export type ExtraFile =
  | string
  | ExtraGenericFile
  | ExtraJsonFile
  | ExtraYamlFile
  | ExtraXmlFile
  | ExtraPomFile
  | ExtraTomlFile;
/**
 * These are configurations provided to each strategy per-path.
 */
export interface ReleaserConfig {
  releaseType: ReleaseType;

  // Versioning config
  versioning?: VersioningStrategyType;
  bumpMinorPreMajor?: boolean;
  bumpPatchForMinorPreMajor?: boolean;
  prereleaseType?: string;

  // Strategy options
  releaseAs?: string;
  skipGithubRelease?: boolean; // Note this should be renamed to skipGitHubRelease in next major release\
  skipChangelog?: boolean;
  draft?: boolean;
  forceTag?: boolean;
  makeLatest?: boolean;
  prerelease?: boolean;
  draftPullRequest?: boolean;
  component?: string;
  packageName?: string;
  includeComponentInTag?: boolean;
  includeVInTag?: boolean;
  includeVInReleaseName?: boolean;
  pullRequestTitlePattern?: string;
  pullRequestHeader?: string;
  pullRequestFooter?: string;
  componentNoSpace?: boolean;
  tagSeparator?: string;
  separatePullRequests?: boolean;
  labels?: string[];
  releaseLabels?: string[];
  extraLabels?: string[];
  initialVersion?: string;
  dateFormat?: string;

  // Changelog options
  changelogSections?: ChangelogSection[];
  changelogPath?: string;
  changelogType?: ChangelogNotesType;
  changelogHost?: string;
  includeCommitAuthors?: boolean;

  // Ruby-only
  versionFile?: string;
  // Java-only
  extraFiles?: ExtraFile[];
  snapshotLabels?: string[];
  skipSnapshot?: boolean;
  // Manifest only
  excludePaths?: string[];
}

export interface CandidateReleasePullRequest {
  path: string;
  pullRequest: ReleasePullRequest;
  config: ReleaserConfig;
}

export interface CandidateRelease extends Release {
  pullRequest: PullRequest;
  path: string;
  draft?: boolean;
  forceTag?: boolean;
  makeLatest?: boolean;
  prerelease?: boolean;
}

interface ReleaserConfigJson {
  'release-type'?: ReleaseType;
  versioning?: VersioningStrategyType;
  'bump-minor-pre-major'?: boolean;
  'bump-patch-for-minor-pre-major'?: boolean;
  'prerelease-type'?: string;
  'changelog-sections'?: ChangelogSection[];
  'release-as'?: string;
  'skip-github-release'?: boolean;
  'skip-changelog'?: boolean;
  draft?: boolean;
  'force-tag-creation'?: boolean;
  'make-latest'?: boolean;
  prerelease?: boolean;
  'draft-pull-request'?: boolean;
  label?: string;
  'release-label'?: string;
  'extra-label'?: string;
  'include-component-in-tag'?: boolean;
  'include-v-in-tag'?: boolean;
  'include-v-in-release-name'?: boolean;
  'changelog-type'?: ChangelogNotesType;
  'changelog-host'?: string;
  'include-commit-authors'?: boolean;
  'pull-request-title-pattern'?: string;
  'pull-request-header'?: string;
  'pull-request-footer'?: string;
  'component-no-space'?: boolean;
  'separate-pull-requests'?: boolean;
  'tag-separator'?: string;
  'extra-files'?: ExtraFile[];
  'version-file'?: string;
  'snapshot-label'?: string; // Java-only
  'skip-snapshot'?: boolean; // Java-only
  'initial-version'?: string;
  'exclude-paths'?: string[]; // manifest-only
  'date-format'?: string;
}

export interface ManifestOptions {
  bootstrapSha?: string;
  lastReleaseSha?: string;
  alwaysLinkLocal?: boolean;
  separatePullRequests?: boolean;
  plugins?: PluginType[];
  fork?: boolean;
  signoff?: string;
  manifestPath?: string;
  labels?: string[];
  releaseLabels?: string[];
  snapshotLabels?: string[];
  skipLabeling?: boolean;
  sequentialCalls?: boolean;
  ignorePullRequestOverrides?: boolean;
  draft?: boolean;
  prerelease?: boolean;
  draftPullRequest?: boolean;
  alwaysUpdate?: boolean;
  groupPullRequestTitlePattern?: string;
  releaseSearchDepth?: number;
  commitSearchDepth?: number;
  commitBatchSize?: number;
  logger?: Logger;
  dateFormat?: string;
}

export interface ReleaserPackageConfig extends ReleaserConfigJson {
  'package-name'?: string;
  component?: string;
  'changelog-path'?: string;
}

export type DirectPluginType = string;
export interface ConfigurablePluginType {
  type: string;
}
export interface LinkedVersionPluginConfig extends ConfigurablePluginType {
  type: 'linked-versions';
  groupName: string;
  components: string[];
  merge?: boolean;
}
export interface SentenceCasePluginConfig extends ConfigurablePluginType {
  specialWords?: string[];
}
export interface WorkspacePluginConfig extends ConfigurablePluginType {
  merge?: boolean;
  considerAllArtifacts?: boolean;
}
export interface NodeWorkspacePluginConfig extends WorkspacePluginConfig {
  updatePeerDependencies?: boolean;
}
export interface GroupPriorityPluginConfig extends ConfigurablePluginType {
  groups: string[];
}
export type PluginType =
  | DirectPluginType
  | ConfigurablePluginType
  | GroupPriorityPluginConfig
  | LinkedVersionPluginConfig
  | SentenceCasePluginConfig
  | WorkspacePluginConfig
  | NodeWorkspacePluginConfig;

/**
 * This is the schema of the manifest config json
 */
export interface ManifestConfig extends ReleaserConfigJson {
  packages: Record<string, ReleaserPackageConfig>;
  'bootstrap-sha'?: string;
  'last-release-sha'?: string;
  'always-link-local'?: boolean;
  plugins?: PluginType[];
  signoff?: string;
  'group-pull-request-title-pattern'?: string;
  'release-search-depth'?: number;
  'commit-search-depth'?: number;
  'commit-batch-size'?: number;
  'sequential-calls'?: boolean;
  'ignore-pull-request-overrides'?: boolean;
  'always-update'?: boolean;
}
// path => version
export type ReleasedVersions = Record<string, Version>;
// path => config
export type RepositoryConfig = Record<string, ReleaserConfig>;

export const DEFAULT_RELEASE_PLEASE_CONFIG = 'release-please-config.json';
export const DEFAULT_RELEASE_PLEASE_MANIFEST = '.release-please-manifest.json';
export const ROOT_PROJECT_PATH = '.';
export const DEFAULT_COMPONENT_NAME = '';
export const DEFAULT_LABELS = ['autorelease: pending'];
export const DEFAULT_RELEASE_LABELS = ['autorelease: tagged'];
export const DEFAULT_SNAPSHOT_LABELS = ['autorelease: snapshot'];
export const SNOOZE_LABEL = 'autorelease: snooze';
const DEFAULT_RELEASE_SEARCH_DEPTH = 400;
const DEFAULT_COMMIT_SEARCH_DEPTH = 500;
const DEFAULT_COMMIT_BATCH_SIZE = 10;

export const MANIFEST_PULL_REQUEST_TITLE_PATTERN = 'chore: release ${branch}';

export interface CreatedRelease extends ScmRelease {
  id: number;
  path: string;
  version: string;
  major: number;
  minor: number;
  patch: number;
  prNumber: number;
}

export class Manifest {
  private repository: Repository;
  private github: Scm;
  readonly repositoryConfig: RepositoryConfig;
  readonly releasedVersions: ReleasedVersions;
  private targetBranch: string;
  private separatePullRequests: boolean;
  private alwaysUpdate: boolean;
  readonly fork: boolean;
  private signoffUser?: string;
  private labels: string[];
  private skipLabeling?: boolean;
  private sequentialCalls?: boolean;
  readonly ignorePullRequestOverrides: boolean;
  private releaseLabels: string[];
  private snapshotLabels: string[];
  readonly plugins: ManifestPlugin[];
  private _strategiesByPath?: Record<string, Strategy>;
  private _pathsByComponent?: Record<string, string[]>;
  private manifestPath: string;
  private bootstrapSha?: string;
  private lastReleaseSha?: string;
  private draft?: boolean;
  private prerelease?: boolean;
  private draftPullRequest?: boolean;
  private groupPullRequestTitlePattern?: string;
  readonly releaseSearchDepth: number;
  readonly commitSearchDepth: number;
  readonly commitBatchSize: number;
  readonly logger: Logger;
  private pullRequestOverflowHandler: PullRequestOverflowHandler;

  /**
   * Create a Manifest from explicit config in code. This assumes that the
   * repository has a single component at the root path.
   *
   * @param {GitHub} github GitHub client
   * @param {string} targetBranch The releaseable base branch
   * @param {RepositoryConfig} repositoryConfig Parsed configuration of path => release configuration
   * @param {ReleasedVersions} releasedVersions Parsed versions of path => latest release version
   * @param {ManifestOptions} manifestOptions Optional. Manifest options
   * @param {string} manifestOptions.bootstrapSha If provided, use this SHA
   *   as the point to consider commits after
   * @param {boolean} manifestOptions.alwaysLinkLocal Option for the node-workspace
   *   plugin
   * @param {boolean} manifestOptions.updatePeerDependencies Option for the node-workspace
   *   plugin
   * @param {boolean} manifestOptions.separatePullRequests If true, create separate pull
   *   requests instead of a single manifest release pull request
   * @param {boolean} manifestOptions.alwaysUpdate If true, always updates pull requests instead of
   *   only when the release notes change
   * @param {boolean} manifestOptions.ignorePullRequestOverrides If true, ignore
   *   BEGIN_COMMIT_OVERRIDE and BEGIN_VERSION_OVERRIDE sections in pull request bodies.
   *   Defaults to `false`
   * @param {PluginType[]} manifestOptions.plugins Any plugins to use for this repository
   * @param {boolean} manifestOptions.fork If true, create pull requests from a fork. Defaults
   *   to `false`
   * @param {string} manifestOptions.signoff Add a Signed-off-by annotation to the commit
   * @param {string} manifestOptions.manifestPath Path to the versions manifest
   * @param {string[]} manifestOptions.labels Labels that denote a pending, untagged release
   *   pull request. Defaults to `[autorelease: pending]`
   * @param {string[]} manifestOptions.releaseLabels Labels to apply to a tagged release
   *   pull request. Defaults to `[autorelease: tagged]`
   */
  constructor(
    github: Scm,
    targetBranch: string,
    repositoryConfig: RepositoryConfig,
    releasedVersions: ReleasedVersions,
    manifestOptions?: ManifestOptions
  ) {
    this.repository = github.repository;
    this.github = github;
    this.targetBranch = targetBranch;
    this.repositoryConfig = repositoryConfig;
    this.releasedVersions = releasedVersions;
    this.manifestPath =
      manifestOptions?.manifestPath || DEFAULT_RELEASE_PLEASE_MANIFEST;
    this.separatePullRequests =
      manifestOptions?.separatePullRequests ??
      Object.keys(repositoryConfig).length === 1;
    this.alwaysUpdate = manifestOptions?.alwaysUpdate || false;
    this.fork = manifestOptions?.fork || false;
    this.signoffUser = manifestOptions?.signoff;
    this.releaseLabels =
      manifestOptions?.releaseLabels || DEFAULT_RELEASE_LABELS;
    this.labels = manifestOptions?.labels || DEFAULT_LABELS;
    this.skipLabeling = manifestOptions?.skipLabeling || false;
    this.sequentialCalls = manifestOptions?.sequentialCalls || false;
    this.ignorePullRequestOverrides =
      manifestOptions?.ignorePullRequestOverrides || false;
    this.snapshotLabels =
      manifestOptions?.snapshotLabels || DEFAULT_SNAPSHOT_LABELS;
    this.bootstrapSha = manifestOptions?.bootstrapSha;
    this.lastReleaseSha = manifestOptions?.lastReleaseSha;
    this.draft = manifestOptions?.draft;
    this.draftPullRequest = manifestOptions?.draftPullRequest;
    this.groupPullRequestTitlePattern =
      manifestOptions?.groupPullRequestTitlePattern;
    this.releaseSearchDepth =
      manifestOptions?.releaseSearchDepth || DEFAULT_RELEASE_SEARCH_DEPTH;
    this.commitSearchDepth =
      manifestOptions?.commitSearchDepth || DEFAULT_COMMIT_SEARCH_DEPTH;
    this.commitBatchSize =
      manifestOptions?.commitBatchSize || DEFAULT_COMMIT_BATCH_SIZE;
    this.logger = manifestOptions?.logger ?? defaultLogger;
    this.plugins = (manifestOptions?.plugins || []).map(pluginType =>
      buildPlugin({
        type: pluginType,
        github: this.github,
        targetBranch: this.targetBranch,
        repositoryConfig: this.repositoryConfig,
        manifestPath: this.manifestPath,
        separatePullRequests: this.separatePullRequests,
      })
    );
    this.pullRequestOverflowHandler = new FilePullRequestOverflowHandler(
      this.github,
      this.logger
    );
  }

  /**
   * Create a Manifest from config files in the repository.
   *
   * @param {GitHub} github GitHub client
   * @param {string} targetBranch The releaseable base branch
   * @param {string} configFile Optional. The path to the manifest config file
   * @param {string} manifestFile Optional. The path to the manifest versions file
   * @param {string} path The single path to check. Optional
   * @returns {Manifest}
   */
  static async fromManifest(
    github: Scm,
    targetBranch: string,
    configFile: string = DEFAULT_RELEASE_PLEASE_CONFIG,
    manifestFile: string = DEFAULT_RELEASE_PLEASE_MANIFEST,
    manifestOptionOverrides: ManifestOptions = {},
    path?: string,
    releaseAs?: string
  ): Promise<Manifest> {
    const [
      {config: repositoryConfig, options: manifestOptions},
      releasedVersions,
    ] = await Promise.all([
      parseConfig(github, configFile, targetBranch, path, releaseAs),
      parseReleasedVersions(github, manifestFile, targetBranch),
    ]);
    return new Manifest(
      github,
      targetBranch,
      repositoryConfig,
      releasedVersions,
      {
        manifestPath: manifestFile,
        ...manifestOptions,
        ...manifestOptionOverrides,
      }
    );
  }

  /**
   * Create a Manifest from explicit config in code. This assumes that the
   * repository has a single component at the root path.
   *
   * @param {GitHub} github GitHub client
   * @param {string} targetBranch The releaseable base branch
   * @param {ReleaserConfig} config Release strategy options
   * @param {ManifestOptions} manifestOptions Optional. Manifest options
   * @param {string} manifestOptions.bootstrapSha If provided, use this SHA
   *   as the point to consider commits after
   * @param {boolean} manifestOptions.alwaysLinkLocal Option for the node-workspace
   *   plugin
   * @param {boolean} manifestOptions.updatePeerDependencies Option for the node-workspace
   *   plugin
   * @param {boolean} manifestOptions.separatePullRequests If true, create separate pull
   *   requests instead of a single manifest release pull request
   * @param {boolean} manifestOptions.ignorePullRequestOverrides If true, ignore
   *   BEGIN_COMMIT_OVERRIDE and BEGIN_VERSION_OVERRIDE sections in pull request bodies.
   *   Defaults to `false`
   * @param {PluginType[]} manifestOptions.plugins Any plugins to use for this repository
   * @param {boolean} manifestOptions.fork If true, create pull requests from a fork. Defaults
   *   to `false`
   * @param {string} manifestOptions.signoff Add a Signed-off-by annotation to the commit
   * @param {string} manifestOptions.manifestPath Path to the versions manifest
   * @param {string[]} manifestOptions.labels Labels that denote a pending, untagged release
   *   pull request. Defaults to `[autorelease: pending]`
   * @param {string[]} manifestOptions.releaseLabels Labels to apply to a tagged release
   *   pull request. Defaults to `[autorelease: tagged]`
   * @returns {Manifest}
   */
  static async fromConfig(
    github: Scm,
    targetBranch: string,
    config: ReleaserConfig,
    manifestOptions?: ManifestOptions,
    path: string = ROOT_PROJECT_PATH
  ): Promise<Manifest> {
    const repositoryConfig: RepositoryConfig = {};
    repositoryConfig[path] = config;
    const strategy = await buildStrategy({
      github,
      ...config,
    });
    const component = await strategy.getBranchComponent();
    const releasedVersions: ReleasedVersions = {};
    const latestVersion = await latestReleaseVersion(
      github,
      targetBranch,
      version => isPublishedVersion(strategy, version),
      config,
      component,
      manifestOptions?.logger
    );
    if (latestVersion) {
      releasedVersions[path] = latestVersion;
    }
    return new Manifest(
      github,
      targetBranch,
      repositoryConfig,
      releasedVersions,
      {
        separatePullRequests: true,
        ...manifestOptions,
      }
    );
  }

  /**
   * Build all candidate pull requests for this repository.
   *
   * Iterates through each path and builds a candidate pull request for component.
   * Applies any configured plugins.
   *
   * @returns {ReleasePullRequest[]} The candidate pull requests to open or update.
   */
  async buildPullRequests(): Promise<ReleasePullRequest[]> {
    this.logger.info('Building pull requests');
    const pathsByComponent = await this.getPathsByComponent();
    const strategiesByPath = await this.getStrategiesByPath();

    // Collect all the SHAs of the latest release packages
    this.logger.info('Collecting release commit SHAs');
    let releasesFound = 0;
    const expectedReleases = Object.keys(strategiesByPath).length;

    // SHAs by path
    const releaseShasByPath: Record<string, string> = {};

    // Releases by path
    const releasesByPath: Record<string, Release> = {};
    this.logger.debug(`release search depth: ${this.releaseSearchDepth}`);
    for await (const release of this.github.releaseIterator({
      maxResults: this.releaseSearchDepth,
    })) {
      const tagName = TagName.parse(release.tagName);
      if (!tagName) {
        this.logger.warn(`Unable to parse release name: ${release.name}`);
        continue;
      }
      const component = tagName.component || DEFAULT_COMPONENT_NAME;
      const paths = pathsByComponent[component] || [];
      if (paths.length === 0) {
        this.logger.warn(
          `Found release tag with component '${component}', but not configured in manifest`
        );
        continue;
      }
      for (const path of paths) {
        const expectedVersion = this.releasedVersions[path];
        if (!expectedVersion) {
          this.logger.warn(
            `Unable to find expected version for path '${path}' in manifest`
          );
          continue;
        }
        if (expectedVersion.toString() === tagName.version.toString()) {
          this.logger.debug(
            `Found release for path ${path}, ${release.tagName}`
          );
          releaseShasByPath[path] = release.sha;
          releasesByPath[path] = {
            name: release.name,
            tag: tagName,
            sha: release.sha,
            notes: release.notes || '',
          };
          releasesFound += 1;
        }
      }

      if (releasesFound >= expectedReleases) {
        break;
      }
    }

    if (releasesFound < expectedReleases) {
      this.logger.warn(
        `Expected ${expectedReleases} releases, only found ${releasesFound}`
      );
      // Fall back to looking for missing releases using expected tags
      const missingPaths = Object.keys(strategiesByPath).filter(
        path => !releasesByPath[path]
      );
      this.logger.warn(`Missing ${missingPaths.length} paths: ${missingPaths}`);
      const missingReleases = await this.backfillReleasesFromTags(
        missingPaths,
        strategiesByPath
      );
      for (const path in missingReleases) {
        releaseShasByPath[path] = missingReleases[path].sha;
        releasesByPath[path] = missingReleases[path];
        releasesFound++;
      }
    }

    const needsBootstrap = releasesFound < expectedReleases;

    if (releasesFound < expectedReleases) {
      this.logger.warn(
        `Expected ${expectedReleases} releases, only found ${releasesFound}`
      );
    }
    for (const path in releasesByPath) {
      const release = releasesByPath[path];
      this.logger.debug(
        `release for path: ${path}, version: ${release.tag.version.toString()}, sha: ${
          release.sha
        }`
      );
    }

    // iterate through commits and collect commits until we have
    // seen all release commits
    this.logger.info('Collecting commits since all latest releases');
    const commits: Commit[] = [];
    this.logger.debug(`commit search depth: ${this.commitSearchDepth}`);
    const commitGenerator = this.github.mergeCommitIterator(this.targetBranch, {
      maxResults: this.commitSearchDepth,
      backfillFiles: true,
      batchSize: this.commitBatchSize,
    });
    const releaseShas = new Set(Object.values(releaseShasByPath));
    this.logger.debug(releaseShas);
    const expectedShas = releaseShas.size;

    // sha => release pull request
    const releasePullRequestsBySha: Record<string, PullRequest> = {};
    let releaseCommitsFound = 0;
    for await (const commit of commitGenerator) {
      if (releaseShas.has(commit.sha)) {
        if (commit.pullRequest) {
          releasePullRequestsBySha[commit.sha] = commit.pullRequest;
        } else {
          this.logger.warn(
            `Release SHA ${commit.sha} did not have an associated pull request`
          );
        }
        releaseCommitsFound += 1;
      }
      if (this.lastReleaseSha && this.lastReleaseSha === commit.sha) {
        this.logger.info(
          `Using configured lastReleaseSha ${this.lastReleaseSha} as last commit.`
        );
        break;
      } else if (needsBootstrap && commit.sha === this.bootstrapSha) {
        this.logger.info(
          `Needed bootstrapping, found configured bootstrapSha ${this.bootstrapSha}`
        );
        break;
      } else if (!needsBootstrap && releaseCommitsFound >= expectedShas) {
        // found enough commits
        break;
      }
      const collectedCommit: Commit = {
        sha: commit.sha,
        message: commit.message,
        files: commit.files,
        pullRequest: commit.pullRequest,
        author: commit.author,
      };
      commits.push(
        this.ignorePullRequestOverrides
          ? removePullRequestOverrides(collectedCommit)
          : collectedCommit
      );
    }

    if (releaseCommitsFound < expectedShas) {
      this.logger.warn(
        `Expected ${expectedShas} commits, only found ${releaseCommitsFound}`
      );
    }

    // split commits by path
    this.logger.info(`Splitting ${commits.length} commits by path`);
    const cs = new CommitSplit({
      includeEmpty: true,
      packagePaths: Object.keys(this.repositoryConfig),
    });
    const splitCommits = cs.split(commits);

    // limit paths to ones since the last release
    let commitsPerPath: Record<string, Commit[]> = {};
    for (const path in this.repositoryConfig) {
      commitsPerPath[path] = commitsAfterSha(
        path === ROOT_PROJECT_PATH ? commits : splitCommits[path],
        releaseShasByPath[path]
      );
    }
    const commitExclude = new CommitExclude(this.repositoryConfig);
    commitsPerPath = commitExclude.excludeCommits(commitsPerPath);

    // backfill latest release tags from manifest
    for (const path in this.repositoryConfig) {
      const latestRelease = releasesByPath[path];
      if (
        !latestRelease &&
        this.releasedVersions[path] &&
        this.releasedVersions[path].toString() !== '0.0.0'
      ) {
        const version = this.releasedVersions[path];
        const strategy = strategiesByPath[path];
        const component = await strategy.getComponent();
        this.logger.info(
          `No latest release found for path: ${path}, component: ${component}, but a previous version (${version.toString()}) was specified in the manifest.`
        );
        releasesByPath[path] = {
          tag: new TagName(
            version,
            component,
            this.repositoryConfig[path].tagSeparator,
            this.repositoryConfig[path].includeVInTag
          ),
          sha: '',
          notes: '',
        };
      }
    }

    let strategies = strategiesByPath;
    for (const plugin of this.plugins) {
      strategies = await plugin.preconfigure(
        strategies,
        commitsPerPath,
        releasesByPath
      );
    }

    // Build dependency graph and track which paths need dependency bumps
    this.logger.info('Building component dependency graph');
    const dependencyGraph = this.buildComponentDependencyGraph();
    const componentsWithChanges = new Set<string>();
    const dependencyBumps = new Map<string, Set<string>>(); // path -> set of changed dependency components

    // Build a complete versionsMap with all component versions for extra-files resolution
    const completeVersionsMap = new Map<string, Version>();
    for (const path in this.repositoryConfig) {
      const strategy = strategies[path];
      const component = await strategy.getComponent();
      if (component) {
        // Use latest release version or current manifest version
        const latestRelease = releasesByPath[path];
        const version =
          latestRelease?.tag.version || this.releasedVersions[path];
        if (version) {
          completeVersionsMap.set(component, version);
          this.logger.debug(
            `Added ${component} version ${version.toString()} to versionsMap`
          );
        }
      }
    }

    // First pass: identify components with actual commits
    for (const path in commitsPerPath) {
      if (commitsPerPath[path].length > 0) {
        const strategy = strategies[path];
        const component = await strategy.getComponent();
        if (component) {
          componentsWithChanges.add(component);
          this.logger.info(
            `Component ${component} has ${commitsPerPath[path].length} commit(s)`
          );
        }
      }
    }

    // Second pass: determine which paths need dependency bumps
    for (const changedComponent of componentsWithChanges) {
      const dependentPaths = this.getDependentPaths(
        changedComponent,
        dependencyGraph
      );

      for (const dependentPath of dependentPaths) {
        // Only trigger dependency bump if the dependent has no commits or doesn't exist in commitsPerPath
        const pathCommits = commitsPerPath[dependentPath] || [];
        if (pathCommits.length === 0) {
          if (!dependencyBumps.has(dependentPath)) {
            dependencyBumps.set(dependentPath, new Set());
          }
          dependencyBumps.get(dependentPath)!.add(changedComponent);

          this.logger.info(
            `${dependentPath} will be bumped due to ${changedComponent} dependency change`
          );
        } else {
          this.logger.debug(
            `${dependentPath} already has commits, no dependency bump needed for ${changedComponent}`
          );
        }
      }
    }

    let newReleasePullRequests: CandidateReleasePullRequest[] = [];
    for (const path in this.repositoryConfig) {
      const config = this.repositoryConfig[path];
      this.logger.info(
        `Building candidate release pull request for path: ${path}`
      );
      this.logger.debug(`type: ${config.releaseType}`);
      this.logger.debug(`targetBranch: ${this.targetBranch}`);
      let pathCommits = parseConventionalCommits(
        commitsPerPath[path] || [],
        this.logger
      );
      // The processCommits hook can be implemented by plugins to
      // post-process commits. This can be used to perform cleanup, e.g,, sentence
      // casing all commit messages:
      for (const plugin of this.plugins) {
        pathCommits = plugin.processCommits(pathCommits);
      }
      this.logger.debug(`commits: ${pathCommits.length}`);
      const latestReleasePullRequest =
        releasePullRequestsBySha[releaseShasByPath[path]];
      if (!latestReleasePullRequest) {
        this.logger.warn('No latest release pull request found.');
      }

      const strategy = strategies[path];
      const latestRelease = releasesByPath[path];

      // Determine if this path needs a dependency bump  
      // Provide completeVersionsMap for extra-files component references
      let bumpOnlyOptions: BumpReleaseOptions | undefined;
      
      // Check if this component's extra-files have component references
      const hasComponentReferences = config.extraFiles?.some(
        file => typeof file === 'object' && 'component' in file && file.component
      );
      
      if (dependencyBumps.has(path) && pathCommits.length === 0) {
        // This path has no commits but has dependency changes
        // Calculate the new version as a patch bump
        const changedDeps = Array.from(dependencyBumps.get(path)!);

        this.logger.info(
          `Forcing patch bump for ${path} due to dependency updates: ${changedDeps.join(
            ', '
          )}`
        );

        // Calculate the new version as a patch bump
        const currentVersion =
          latestRelease?.tag.version || new Version(0, 0, 0);
        const newVersion = new Version(
          currentVersion.major,
          currentVersion.minor,
          currentVersion.patch + 1,
          currentVersion.preRelease,
          currentVersion.build
        );

        bumpOnlyOptions = {
          newVersion,
          versionsMap: completeVersionsMap,
          forceBump: true,
        };
        
        this.logger.debug(
          `Passing versionsMap to ${path} (dependency bump) with ${completeVersionsMap.size} components: ${Array.from(completeVersionsMap.keys()).join(', ')}`
        );
      } else if (hasComponentReferences && completeVersionsMap.size > 0 && pathCommits.length > 0) {
        // Provide versionsMap for components with commits AND component references in extra-files
        // This allows extra-files with component references to be updated
        bumpOnlyOptions = {
          versionsMap: completeVersionsMap,
          forceBump: false,
        };
        
        this.logger.debug(
          `Passing versionsMap to ${path} (has component refs) with ${completeVersionsMap.size} components: ${Array.from(completeVersionsMap.keys()).join(', ')}`
        );
      }

      const releasePullRequest = await strategy.buildReleasePullRequest(
        pathCommits,
        latestRelease,
        config.draftPullRequest ?? this.draftPullRequest,
        this.labels,
        bumpOnlyOptions
      );
      if (releasePullRequest) {
        // Update completeVersionsMap with the new version for this component
        const component = await strategy.getComponent();
        if (component) {
          completeVersionsMap.set(
            component,
            releasePullRequest.version || latestRelease?.tag.version
          );
          this.logger.info(
            `Added ${component} version ${releasePullRequest.version?.toString()} to versionsMap`
          );
        }

        // Add dependency update note if this was a dependency bump
        if (bumpOnlyOptions && dependencyBumps.has(path)) {
          const changedDeps = Array.from(dependencyBumps.get(path)!);
          const depNote = `\n### Dependencies\n\n* Updated dependencies: ${changedDeps.join(
            ', '
          )}\n`;

          // Add to the release notes
          if (releasePullRequest.body.releaseData.length > 0) {
            const releaseData = releasePullRequest.body.releaseData[0];
            releaseData.notes = (releaseData.notes || '') + depNote;
          }
        }

        // Update manifest, but only for valid release version - this will skip SNAPSHOT from java strategy
        if (
          releasePullRequest.version &&
          isPublishedVersion(strategy, releasePullRequest.version)
        ) {
          const versionsMap: VersionsMap = new Map();
          versionsMap.set(path, releasePullRequest.version);
          releasePullRequest.updates.push({
            path: this.manifestPath,
            createIfMissing: false,
            updater: new ReleasePleaseManifest({
              version: releasePullRequest.version,
              versionsMap,
            }),
          });
        }
        newReleasePullRequests.push({
          path,
          config,
          pullRequest: releasePullRequest,
        });
      }
    }

    // Combine pull requests into 1 unless configured for separate
    // pull requests
    if (!this.separatePullRequests) {
      const mergeOptions: MergeOptions = {
        pullRequestTitlePattern: this.groupPullRequestTitlePattern,
      };
      // Find the first repositoryConfig item that has a set value
      // for the options that can be passed to the merge plugin
      for (const path in this.repositoryConfig) {
        const config = this.repositoryConfig[path];
        if (
          'pullRequestHeader' in config &&
          !('pullRequestHeader' in mergeOptions)
        ) {
          mergeOptions.pullRequestHeader = config.pullRequestHeader;
        }
        if (
          'pullRequestFooter' in config &&
          !('pullRequestFooter' in mergeOptions)
        ) {
          mergeOptions.pullRequestFooter = config.pullRequestFooter;
        }
        if (
          'componentNoSpace' in config &&
          !('componentNoSpace' in mergeOptions)
        ) {
          mergeOptions.componentNoSpace = config.componentNoSpace;
        }
      }
      this.plugins.push(
        new Merge(
          this.github,
          this.targetBranch,
          this.repositoryConfig,
          mergeOptions
        )
      );
    }

    for (const plugin of this.plugins) {
      this.logger.debug(`running plugin: ${plugin.constructor.name}`);
      newReleasePullRequests = await plugin.run(newReleasePullRequests);
    }

    return newReleasePullRequests.map(
      pullRequestWithConfig => pullRequestWithConfig.pullRequest
    );
  }

  private async backfillReleasesFromTags(
    missingPaths: string[],
    strategiesByPath: Record<string, Strategy>
  ): Promise<Record<string, Release>> {
    const releasesByPath: Record<string, Release> = {};
    const allTags = await this.getAllTags();
    for (const path of missingPaths) {
      const expectedVersion = this.releasedVersions[path];
      if (!expectedVersion) {
        this.logger.warn(`No version for path ${path}`);
        continue;
      }
      const component = await strategiesByPath[path].getComponent();
      const expectedTag = new TagName(
        expectedVersion,
        component,
        this.repositoryConfig[path].tagSeparator,
        this.repositoryConfig[path].includeVInTag
      );
      this.logger.debug(`looking for tagName: ${expectedTag.toString()}`);
      const foundTag = allTags[expectedTag.toString()];
      if (foundTag) {
        this.logger.debug(`found: ${foundTag.name} ${foundTag.sha}`);
        releasesByPath[path] = {
          name: foundTag.name,
          tag: expectedTag,
          sha: foundTag.sha,
          notes: '',
        };
      } else {
        if (
          strategiesByPath[ROOT_PROJECT_PATH] &&
          this.repositoryConfig[path].skipGithubRelease
        ) {
          this.logger.debug('could not find release, checking root package');
          const rootComponent = await strategiesByPath[
            ROOT_PROJECT_PATH
          ].getComponent();
          const rootTag = new TagName(
            expectedVersion,
            rootComponent,
            this.repositoryConfig[ROOT_PROJECT_PATH].tagSeparator,
            this.repositoryConfig[ROOT_PROJECT_PATH].includeVInTag
          );
          const foundTag = allTags[rootTag.toString()];
          if (foundTag) {
            this.logger.debug(
              `found rootTag: ${foundTag.name} ${foundTag.sha}`
            );
            releasesByPath[path] = {
              name: foundTag.name,
              tag: rootTag,
              sha: foundTag.sha,
              notes: '',
            };
          }
        }
      }
    }
    return releasesByPath;
  }

  private async getAllTags(): Promise<Record<string, ScmTag>> {
    const allTags: Record<string, ScmTag> = {};
    for await (const tag of this.github.tagIterator()) {
      allTags[tag.name] = tag;
    }
    return allTags;
  }

  /**
   * Opens/updates all candidate release pull requests for this repository.
   *
   * @returns {PullRequest[]} Pull request numbers of release pull requests
   */
  async createPullRequests(): Promise<(PullRequest | undefined)[]> {
    const candidatePullRequests = await this.buildPullRequests();
    if (candidatePullRequests.length === 0) {
      return [];
    }

    // if there are any merged, pending release pull requests, don't open
    // any new release PRs
    const mergedPullRequestsGenerator = this.findMergedReleasePullRequests();
    for await (const _ of mergedPullRequestsGenerator) {
      this.logger.warn(
        'There are untagged, merged release PRs outstanding - aborting'
      );
      return [];
    }

    // collect open and snoozed release pull requests
    const openPullRequests = await this.findOpenReleasePullRequests();
    const snoozedPullRequests = await this.findSnoozedReleasePullRequests();

    if (this.sequentialCalls) {
      const pullRequests: PullRequest[] = [];
      for (const pullRequest of candidatePullRequests) {
        const resultPullRequest = await this.createOrUpdatePullRequest(
          pullRequest,
          openPullRequests,
          snoozedPullRequests
        );
        if (resultPullRequest) pullRequests.push(resultPullRequest);
      }
      return pullRequests;
    } else {
      const promises: Promise<PullRequest | undefined>[] = [];
      for (const pullRequest of candidatePullRequests) {
        promises.push(
          this.createOrUpdatePullRequest(
            pullRequest,
            openPullRequests,
            snoozedPullRequests
          )
        );
      }
      const pullNumbers = await Promise.all(promises);
      // reject any pull numbers that were not created or updated
      return pullNumbers.filter(number => !!number);
    }
  }

  private async findOpenReleasePullRequests(): Promise<PullRequest[]> {
    this.logger.info('Looking for open release pull requests');
    const openPullRequests: PullRequest[] = [];
    const generator = this.github.pullRequestIterator(
      this.targetBranch,
      'OPEN',
      Number.MAX_SAFE_INTEGER,
      false
    );
    for await (const openPullRequest of generator) {
      if (
        hasAllLabels(this.labels, openPullRequest.labels) ||
        hasAllLabels(this.snapshotLabels, openPullRequest.labels)
      ) {
        const body = await this.pullRequestOverflowHandler.parseOverflow(
          openPullRequest
        );
        if (body) {
          // maybe replace with overflow body
          openPullRequests.push({
            ...openPullRequest,
            body: body.toString(),
          });
        }
      }
    }
    this.logger.info(
      `found ${openPullRequests.length} open release pull requests.`
    );
    return openPullRequests;
  }

  private async findSnoozedReleasePullRequests(): Promise<PullRequest[]> {
    this.logger.info('Looking for snoozed release pull requests');
    const snoozedPullRequests: PullRequest[] = [];
    const closedGenerator = this.github.pullRequestIterator(
      this.targetBranch,
      'CLOSED',
      200,
      false
    );
    for await (const closedPullRequest of closedGenerator) {
      if (
        hasAllLabels([SNOOZE_LABEL], closedPullRequest.labels) &&
        BranchName.parse(closedPullRequest.headBranchName, this.logger)
      ) {
        const body = await this.pullRequestOverflowHandler.parseOverflow(
          closedPullRequest
        );
        if (body) {
          // maybe replace with overflow body
          snoozedPullRequests.push({
            ...closedPullRequest,
            body: body.toString(),
          });
        }
      }
    }
    this.logger.info(
      `found ${snoozedPullRequests.length} snoozed release pull requests.`
    );
    return snoozedPullRequests;
  }

  private async createOrUpdatePullRequest(
    pullRequest: ReleasePullRequest,
    openPullRequests: PullRequest[],
    snoozedPullRequests: PullRequest[]
  ): Promise<PullRequest | undefined> {
    // look for existing, open pull request
    const existing = openPullRequests.find(
      openPullRequest =>
        openPullRequest.headBranchName === pullRequest.headRefName
    );
    if (existing) {
      return this.alwaysUpdate
        ? await this.updateExistingPullRequest(existing, pullRequest)
        : await this.maybeUpdateExistingPullRequest(existing, pullRequest);
    }

    // look for closed, snoozed pull request
    const snoozed = snoozedPullRequests.find(
      openPullRequest =>
        openPullRequest.headBranchName === pullRequest.headRefName
    );
    if (snoozed) {
      return this.alwaysUpdate
        ? await this.updateExistingPullRequest(snoozed, pullRequest)
        : await this.maybeUpdateSnoozedPullRequest(snoozed, pullRequest);
    }

    const body = await this.pullRequestOverflowHandler.handleOverflow(
      pullRequest
    );
    const message = this.signoffUser
      ? signoffCommitMessage(pullRequest.title.toString(), this.signoffUser)
      : pullRequest.title.toString();
    const newPullRequest = await this.github.createPullRequest(
      {
        headBranchName: pullRequest.headRefName,
        baseBranchName: this.targetBranch,
        number: -1,
        title: pullRequest.title.toString(),
        body,
        labels: this.skipLabeling ? [] : pullRequest.labels,
        files: [],
      },
      this.targetBranch,
      message,
      pullRequest.updates,
      {
        fork: this.fork,
        draft: pullRequest.draft,
      }
    );

    return newPullRequest;
  }

  /// only update an existing pull request if it has release note changes
  private async maybeUpdateExistingPullRequest(
    existing: PullRequest,
    pullRequest: ReleasePullRequest
  ): Promise<PullRequest | undefined> {
    // If unchanged, no need to push updates
    if (existing.body === pullRequest.body.toString()) {
      this.logger.info(
        `PR https://github.com/${this.repository.owner}/${this.repository.repo}/pull/${existing.number} remained the same`
      );
      return undefined;
    }
    return await this.updateExistingPullRequest(existing, pullRequest);
  }

  /// only update a snoozed pull request if it has release note changes
  private async maybeUpdateSnoozedPullRequest(
    snoozed: PullRequest,
    pullRequest: ReleasePullRequest
  ): Promise<PullRequest | undefined> {
    // If unchanged, no need to push updates
    if (snoozed.body === pullRequest.body.toString()) {
      this.logger.info(
        `PR https://github.com/${this.repository.owner}/${this.repository.repo}/pull/${snoozed.number} remained the same`
      );
      return undefined;
    }
    const updatedPullRequest = await this.updateExistingPullRequest(
      snoozed,
      pullRequest
    );
    // TODO: consider leaving the snooze label
    await this.github.removeIssueLabels([SNOOZE_LABEL], snoozed.number);
    return updatedPullRequest;
  }

  /// force an update to an existing pull request
  private async updateExistingPullRequest(
    existing: PullRequest,
    pullRequest: ReleasePullRequest
  ): Promise<PullRequest> {
    return await this.github.updatePullRequest(
      existing.number,
      pullRequest,
      this.targetBranch,
      {
        fork: this.fork,
        signoffUser: this.signoffUser,
        pullRequestOverflowHandler: this.pullRequestOverflowHandler,
      }
    );
  }

  private async *findMergedReleasePullRequests() {
    // Find merged release pull requests
    const pullRequestGenerator = this.github.pullRequestIterator(
      this.targetBranch,
      'MERGED',
      200,
      false
    );
    for await (const pullRequest of pullRequestGenerator) {
      if (!hasAllLabels(this.labels, pullRequest.labels)) {
        continue;
      }
      this.logger.debug(
        `Found pull request #${pullRequest.number}: '${pullRequest.title}'`
      );

      // if the pull request body overflows, handle it
      const pullRequestBody =
        await this.pullRequestOverflowHandler.parseOverflow(pullRequest);
      if (!pullRequestBody) {
        this.logger.debug('could not parse pull request body as a release PR');
        continue;
      }
      // replace with the complete fetched body
      yield {
        ...pullRequest,
        body: pullRequestBody.toString(),
      };
    }
  }

  /**
   * Find merged, untagged releases and build candidate releases to tag.
   *
   * @returns {CandidateRelease[]} List of release candidates
   */
  async buildReleases(): Promise<CandidateRelease[]> {
    this.logger.info('Building releases');
    const strategiesByPath = await this.getStrategiesByPath();

    // Find merged release pull requests
    const generator = await this.findMergedReleasePullRequests();
    const candidateReleases: CandidateRelease[] = [];
    for await (const pullRequest of generator) {
      for (const path in this.repositoryConfig) {
        const config = this.repositoryConfig[path];
        this.logger.info(`Building release for path: ${path}`);
        this.logger.debug(`type: ${config.releaseType}`);
        this.logger.debug(`targetBranch: ${this.targetBranch}`);
        const strategy = strategiesByPath[path];
        const releases = await strategy.buildReleases(pullRequest, {
          groupPullRequestTitlePattern: this.groupPullRequestTitlePattern,
        });
        for (const release of releases) {
          candidateReleases.push({
            ...release,
            path,
            pullRequest,
            draft: config.draft ?? this.draft,
            forceTag: config.forceTag,
            makeLatest: config.makeLatest,
            prerelease:
              config.prerelease &&
              (!!release.tag.version.preRelease ||
                release.tag.version.major === 0),
          });
        }
      }
    }

    return candidateReleases;
  }

  /**
   * Find merged, untagged releases. For each release, create a GitHub release,
   * comment on the pull request used to generated it and update the pull request
   * labels.
   *
   * @returns {GitHubRelease[]} List of created GitHub releases
   */
  async createReleases(): Promise<(CreatedRelease | undefined)[]> {
    const releasesByPullRequest: Record<number, CandidateRelease[]> = {};
    const pullRequestsByNumber: Record<number, PullRequest> = {};
    for (const release of await this.buildReleases()) {
      pullRequestsByNumber[release.pullRequest.number] = release.pullRequest;
      if (releasesByPullRequest[release.pullRequest.number]) {
        releasesByPullRequest[release.pullRequest.number].push(release);
      } else {
        releasesByPullRequest[release.pullRequest.number] = [release];
      }
    }

    if (this.sequentialCalls) {
      const resultReleases: CreatedRelease[] = [];
      for (const pullNumber in releasesByPullRequest) {
        const releases = await this.createReleasesForPullRequest(
          releasesByPullRequest[pullNumber],
          pullRequestsByNumber[pullNumber]
        );
        resultReleases.push(...releases);
      }
      return resultReleases;
    } else {
      const promises: Promise<CreatedRelease[]>[] = [];
      for (const pullNumber in releasesByPullRequest) {
        promises.push(
          this.createReleasesForPullRequest(
            releasesByPullRequest[pullNumber],
            pullRequestsByNumber[pullNumber]
          )
        );
      }
      const releases = await Promise.all(promises);
      return releases.reduce((collection, r) => collection.concat(r), []);
    }
  }

  private async createReleasesForPullRequest(
    releases: CandidateRelease[],
    pullRequest: PullRequest
  ): Promise<CreatedRelease[]> {
    this.logger.info(
      `Creating ${releases.length} releases for pull #${pullRequest.number}`
    );
    const duplicateReleases: DuplicateReleaseError[] = [];
    const githubReleases: CreatedRelease[] = [];
    let error: unknown | undefined;
    for (const release of releases) {
      // stop releasing once we hit an error
      if (error) continue;
      try {
        githubReleases.push(await this.createRelease(release, pullRequest));
      } catch (err) {
        if (err instanceof DuplicateReleaseError) {
          this.logger.warn(`Duplicate release tag: ${release.tag.toString()}`);
          duplicateReleases.push(err);
        } else {
          error = err;
        }
      }
    }

    if (githubReleases.length > 0) {
      // comment on pull request about the successful releases
      const releaseList = githubReleases
        .map(({tagName, url}) => `- [${tagName}](${url})`)
        .join('\n');
      const comment = `🤖 Created releases:\n\n${releaseList}\n\n:sunflower:`;
      await this.github.commentOnIssue(comment, pullRequest.number);
    }

    if (error) {
      throw error;
    }

    if (duplicateReleases.length > 0) {
      if (
        duplicateReleases.length + githubReleases.length ===
        releases.length
      ) {
        // we've either tagged all releases or they were duplicates:
        // adjust tags on pullRequest
        await this.github.removeIssueLabels(this.labels, pullRequest.number);
        await this.github.addIssueLabels(
          this.releaseLabels,
          pullRequest.number
        );
      }
      if (githubReleases.length === 0) {
        // If all releases were duplicate, throw a duplicate error
        throw duplicateReleases[0];
      }
    } else {
      // adjust tags on pullRequest
      await this.github.removeIssueLabels(this.labels, pullRequest.number);
      await this.github.addIssueLabels(this.releaseLabels, pullRequest.number);
    }

    return githubReleases;
  }

  private async createRelease(
    release: CandidateRelease,
    pullRequest: PullRequest
  ): Promise<CreatedRelease> {
    const githubRelease = await this.github.createRelease(release, {
      draft: release.draft,
      prerelease: release.prerelease,
      forceTag: release.forceTag,
      makeLatest: release.makeLatest,
    });

    return {
      ...githubRelease,
      path: release.path,
      version: release.tag.version.toString(),
      major: release.tag.version.major,
      minor: release.tag.version.minor,
      patch: release.tag.version.patch,
      prNumber: pullRequest.number,
    };
  }

  private async getStrategiesByPath(): Promise<Record<string, Strategy>> {
    if (!this._strategiesByPath) {
      this.logger.info('Building strategies by path');
      this._strategiesByPath = {};
      for (const path in this.repositoryConfig) {
        const config = this.repositoryConfig[path];
        this.logger.debug(`${path}: ${config.releaseType}`);
        const strategy = await buildStrategy({
          ...config,
          github: this.github,
          path,
          targetBranch: this.targetBranch,
        });
        this._strategiesByPath[path] = strategy;
      }
    }
    return this._strategiesByPath;
  }

  private async getPathsByComponent(): Promise<Record<string, string[]>> {
    if (!this._pathsByComponent) {
      this._pathsByComponent = {};
      const strategiesByPath = await this.getStrategiesByPath();
      for (const path in this.repositoryConfig) {
        const strategy = strategiesByPath[path];
        const component = (await strategy.getComponent()) || '';
        if (!this._pathsByComponent[component]) {
          this._pathsByComponent[component] = [];
        }
        this._pathsByComponent[component].push(path);
      }
    }
    return this._pathsByComponent;
  }

  /**
   * Build a dependency graph from extra-files component references.
   * Returns a map of component -> list of paths that depend on it.
   */
  private buildComponentDependencyGraph(): Map<string, Set<string>> {
    const dependencyGraph = new Map<string, Set<string>>();

    for (const path in this.repositoryConfig) {
      const config = this.repositoryConfig[path];
      const extraFiles = config.extraFiles || [];

      for (const extraFile of extraFiles) {
        if (typeof extraFile === 'object' && extraFile.component) {
          // Default bumpDependents to true
          const bumpOnChange = extraFile.bumpDependents ?? true;

          if (bumpOnChange) {
            if (!dependencyGraph.has(extraFile.component)) {
              dependencyGraph.set(extraFile.component, new Set());
            }
            dependencyGraph.get(extraFile.component)!.add(path);

            this.logger.debug(
              `Dependency: ${path} depends on component ${extraFile.component}`
            );
          }
        }
      }
    }

    return dependencyGraph;
  }

  /**
   * Get all paths that depend on the given component.
   */
  private getDependentPaths(
    component: string,
    dependencyGraph: Map<string, Set<string>>
  ): Set<string> {
    return dependencyGraph.get(component) || new Set();
  }
}

/**
 * Helper to convert parsed JSON releaser config into ReleaserConfig for
 * the Manifest.
 *
 * @param {ReleaserPackageConfig} config Parsed configuration from JSON file.
 * @returns {ReleaserConfig}
 */
function extractReleaserConfig(
  config: ReleaserPackageConfig
): Partial<ReleaserConfig> {
  return {
    releaseType: config['release-type'],
    bumpMinorPreMajor: config['bump-minor-pre-major'],
    bumpPatchForMinorPreMajor: config['bump-patch-for-minor-pre-major'],
    prereleaseType: config['prerelease-type'],
    versioning: config['versioning'],
    changelogSections: config['changelog-sections'],
    changelogPath: config['changelog-path'],
    changelogHost: config['changelog-host'],
    includeCommitAuthors: config['include-commit-authors'],
    releaseAs: config['release-as'],
    skipGithubRelease: config['skip-github-release'],
    skipChangelog: config['skip-changelog'],
    draft: config.draft,
    forceTag: config['force-tag-creation'],
    makeLatest: config['make-latest'],
    prerelease: config.prerelease,
    draftPullRequest: config['draft-pull-request'],
    component: config['component'],
    packageName: config['package-name'],
    versionFile: config['version-file'],
    extraFiles: config['extra-files'],
    includeComponentInTag: config['include-component-in-tag'],
    includeVInTag: config['include-v-in-tag'],
    includeVInReleaseName: config['include-v-in-release-name'],
    changelogType: config['changelog-type'],
    pullRequestTitlePattern: config['pull-request-title-pattern'],
    pullRequestHeader: config['pull-request-header'],
    pullRequestFooter: config['pull-request-footer'],
    componentNoSpace: config['component-no-space'],
    tagSeparator: config['tag-separator'],
    separatePullRequests: config['separate-pull-requests'],
    labels: config['label']?.split(','),
    releaseLabels: config['release-label']?.split(','),
    extraLabels: config['extra-label']?.split(','),
    skipSnapshot: config['skip-snapshot'],
    initialVersion: config['initial-version'],
    excludePaths: config['exclude-paths'],
    dateFormat: config['date-format'],
  };
}

/**
 * Helper to convert fetch the manifest config from the repository and
 * parse into configuration for the Manifest.
 *
 * @param {GitHub} github GitHub client
 * @param {string} configFile Path in the repository to the manifest config
 * @param {string} branch Branch to fetch the config file from
 * @param {string} onlyPath Optional. Use only the given package
 * @param {string} releaseAs Optional. Override release-as and use the given version
 */
async function parseConfig(
  github: Scm,
  configFile: string,
  branch: string,
  onlyPath?: string,
  releaseAs?: string
): Promise<{config: RepositoryConfig; options: ManifestOptions}> {
  const config = await fetchManifestConfig(github, configFile, branch);
  const defaultConfig = extractReleaserConfig(config);
  const repositoryConfig: RepositoryConfig = {};
  for (const path in config.packages) {
    if (onlyPath && onlyPath !== path) continue;
    repositoryConfig[path] = mergeReleaserConfig(
      defaultConfig,
      extractReleaserConfig(config.packages[path])
    );
    if (releaseAs) {
      repositoryConfig[path].releaseAs = releaseAs;
    }
  }
  const configLabel = config['label'];
  const configReleaseLabel = config['release-label'];
  const configSnapshotLabel = config['snapshot-label'];
  const configExtraLabel = config['extra-label'];
  const manifestOptions = {
    bootstrapSha: config['bootstrap-sha'],
    lastReleaseSha: config['last-release-sha'],
    alwaysLinkLocal: config['always-link-local'],
    separatePullRequests: config['separate-pull-requests'],
    alwaysUpdate: config['always-update'],
    groupPullRequestTitlePattern: config['group-pull-request-title-pattern'],
    plugins: config['plugins'],
    signoff: config['signoff'],
    labels: configLabel?.split(','),
    releaseLabels: configReleaseLabel?.split(','),
    snapshotLabels: configSnapshotLabel?.split(','),
    extraLabels: configExtraLabel?.split(','),
    releaseSearchDepth: config['release-search-depth'],
    commitSearchDepth: config['commit-search-depth'],
    commitBatchSize: config['commit-batch-size'],
    sequentialCalls: config['sequential-calls'],
    ignorePullRequestOverrides: config['ignore-pull-request-overrides'],
  };
  return {config: repositoryConfig, options: manifestOptions};
}

/**
 * Helper to fetch manifest config
 *
 * @param {GitHub} github
 * @param {string} configFile
 * @param {string} branch
 * @returns {ManifestConfig}
 * @throws {ConfigurationError} if missing the manifest config file
 */
async function fetchManifestConfig(
  github: Scm,
  configFile: string,
  branch: string
): Promise<ManifestConfig> {
  try {
    return await github.getFileJson<ManifestConfig>(configFile, branch);
  } catch (e) {
    if (e instanceof FileNotFoundError) {
      throw new ConfigurationError(
        `Missing required manifest config: ${configFile}`,
        'base',
        `${github.repository.owner}/${github.repository.repo}`
      );
    } else if (e instanceof SyntaxError) {
      throw new ConfigurationError(
        `Failed to parse manifest config JSON: ${configFile}\n${e.message}`,
        'base',
        `${github.repository.owner}/${github.repository.repo}`
      );
    }
    throw e;
  }
}

/**
 * Helper to parse the manifest versions file.
 *
 * @param {GitHub} github GitHub client
 * @param {string} manifestFile Path in the repository to the versions file
 * @param {string} branch Branch to fetch the versions file from
 * @returns {Record<string, string>}
 */
async function parseReleasedVersions(
  github: Scm,
  manifestFile: string,
  branch: string
): Promise<ReleasedVersions> {
  const manifestJson = await fetchReleasedVersions(
    github,
    manifestFile,
    branch
  );
  const releasedVersions: ReleasedVersions = {};
  for (const path in manifestJson) {
    releasedVersions[path] = Version.parse(manifestJson[path]);
  }
  return releasedVersions;
}

/**
 * Helper to fetch manifest config
 *
 * @param {GitHub} github
 * @param {string} manifestFile
 * @param {string} branch
 * @throws {ConfigurationError} if missing the manifest config file
 */
async function fetchReleasedVersions(
  github: Scm,
  manifestFile: string,
  branch: string
): Promise<Record<string, string>> {
  try {
    return await github.getFileJson<Record<string, string>>(
      manifestFile,
      branch
    );
  } catch (e) {
    if (e instanceof FileNotFoundError) {
      throw new ConfigurationError(
        `Missing required manifest versions: ${manifestFile}`,
        'base',
        `${github.repository.owner}/${github.repository.repo}`
      );
    } else if (e instanceof SyntaxError) {
      throw new ConfigurationError(
        `Failed to parse manifest versions JSON: ${manifestFile}\n${e.message}`,
        'base',
        `${github.repository.owner}/${github.repository.repo}`
      );
    }
    throw e;
  }
}

function isPublishedVersion(strategy: Strategy, version: Version): boolean {
  return strategy.isPublishedVersion
    ? strategy.isPublishedVersion(version)
    : true;
}

/**
 * Find the most recent matching release tag on the branch we're
 * configured for.
 *
 * @param github GitHub client instance.
 * @param {string} targetBranch Name of the scanned branch.
 * @param releaseFilter Validator function for release version. Used to filter-out SNAPSHOT releases for Java strategy.
 * @param {string} prefix Limit the release to a specific component.
 */
async function latestReleaseVersion(
  github: Scm,
  targetBranch: string,
  releaseFilter: (version: Version) => boolean,
  config: ReleaserConfig,
  prefix?: string,
  logger: Logger = defaultLogger
): Promise<Version | undefined> {
  const branchPrefix = prefix
    ? prefix.endsWith('-')
      ? prefix.replace(/-$/, '')
      : prefix
    : undefined;

  logger.info(
    `Looking for latest release on branch: ${targetBranch} with prefix: ${prefix}`
  );

  // collect set of recent commit SHAs seen to verify that the release
  // is in the current branch
  const commitShas = new Set<string>();

  const candidateReleaseVersions: Version[] = [];
  // only look at the last 250 or so commits to find the latest tag - we
  // don't want to scan the entire repository history if this repo has never
  // been released
  const generator = github.mergeCommitIterator(targetBranch, {
    maxResults: 250,
  });
  for await (const commitWithPullRequest of generator) {
    commitShas.add(commitWithPullRequest.sha);
    const mergedPullRequest = commitWithPullRequest.pullRequest;
    if (!mergedPullRequest?.mergeCommitOid) {
      logger.trace(
        `skipping commit: ${commitWithPullRequest.sha} missing merged pull request`
      );
      continue;
    }

    const branchName = BranchName.parse(
      mergedPullRequest.headBranchName,
      logger
    );
    if (!branchName) {
      logger.trace(
        `skipping commit: ${commitWithPullRequest.sha} unrecognized branch name: ${mergedPullRequest.headBranchName}`
      );
      continue;
    }

    // If branchPrefix is specified, ensure it is found in the branch name.
    // If branchPrefix is not specified, component should also be undefined.
    if (branchName.getComponent() !== branchPrefix) {
      logger.trace(
        `skipping commit: ${
          commitWithPullRequest.sha
        } branch component ${branchName.getComponent()} doesn't match expected prefix: ${branchPrefix}`
      );
      continue;
    }

    const pullRequestTitle = PullRequestTitle.parse(
      mergedPullRequest.title,
      config.pullRequestTitlePattern,
      config.componentNoSpace,
      logger
    );
    if (!pullRequestTitle) {
      logger.trace(
        `skipping commit: ${commitWithPullRequest.sha} couldn't parse pull request title: ${mergedPullRequest.title}`
      );
      continue;
    }

    const version = pullRequestTitle.getVersion();
    if (version && releaseFilter(version)) {
      logger.debug(
        `Found latest release pull request: ${mergedPullRequest.number} version: ${version}`
      );
      candidateReleaseVersions.push(version);
      break;
    }
  }

  // If not found from recent pull requests, look at releases. Iterate
  // through releases finding valid tags, then cross reference
  const releaseGenerator = github.releaseIterator();
  for await (const release of releaseGenerator) {
    const tagName = TagName.parse(release.tagName);
    if (!tagName) {
      continue;
    }

    if (tagMatchesConfig(tagName, branchPrefix, config.includeComponentInTag)) {
      logger.debug(`found release for ${prefix}`, tagName.version);
      if (!commitShas.has(release.sha)) {
        logger.debug(
          `SHA not found in recent commits to branch ${targetBranch}, skipping`
        );
        continue;
      }
      candidateReleaseVersions.push(tagName.version);
    }
  }
  logger.debug(
    `found ${candidateReleaseVersions.length} possible releases.`,
    candidateReleaseVersions
  );

  if (candidateReleaseVersions.length > 0) {
    // Find largest release number (sort descending then return first)
    return candidateReleaseVersions.sort((a, b) => b.compare(a))[0];
  }

  // If not found from recent pull requests or releases, look at tags. Iterate
  // through tags and cross reference against SHAs in this branch
  const tagGenerator = github.tagIterator();
  const candidateTagVersion: Version[] = [];
  for await (const tag of tagGenerator) {
    const tagName = TagName.parse(tag.name);
    if (!tagName) {
      continue;
    }

    if (tagMatchesConfig(tagName, branchPrefix, config.includeComponentInTag)) {
      if (!commitShas.has(tag.sha)) {
        logger.debug(
          `SHA not found in recent commits to branch ${targetBranch}, skipping`
        );
        continue;
      }
      candidateTagVersion.push(tagName.version);
    }
  }
  logger.debug(
    `found ${candidateTagVersion.length} possible tags.`,
    candidateTagVersion
  );

  // Find largest release number (sort descending then return first)
  return candidateTagVersion.sort((a, b) => b.compare(a))[0];
}

function mergeReleaserConfig(
  defaultConfig: Partial<ReleaserConfig>,
  pathConfig: Partial<ReleaserConfig>
): ReleaserConfig {
  return {
    releaseType: pathConfig.releaseType ?? defaultConfig.releaseType ?? 'node',
    bumpMinorPreMajor:
      pathConfig.bumpMinorPreMajor ?? defaultConfig.bumpMinorPreMajor,
    bumpPatchForMinorPreMajor:
      pathConfig.bumpPatchForMinorPreMajor ??
      defaultConfig.bumpPatchForMinorPreMajor,
    prereleaseType: pathConfig.prereleaseType ?? defaultConfig.prereleaseType,
    versioning: pathConfig.versioning ?? defaultConfig.versioning,
    changelogSections:
      pathConfig.changelogSections ?? defaultConfig.changelogSections,
    changelogPath: pathConfig.changelogPath ?? defaultConfig.changelogPath,
    changelogHost: pathConfig.changelogHost ?? defaultConfig.changelogHost,
    changelogType: pathConfig.changelogType ?? defaultConfig.changelogType,
    includeCommitAuthors:
      pathConfig.includeCommitAuthors ?? defaultConfig.includeCommitAuthors,
    releaseAs: pathConfig.releaseAs ?? defaultConfig.releaseAs,
    skipGithubRelease:
      pathConfig.skipGithubRelease ?? defaultConfig.skipGithubRelease,
    skipChangelog: pathConfig.skipChangelog ?? defaultConfig.skipChangelog,
    draft: pathConfig.draft ?? defaultConfig.draft,
    forceTag: pathConfig.forceTag ?? defaultConfig.forceTag,
    makeLatest: pathConfig.makeLatest ?? defaultConfig.makeLatest,
    draftPullRequest:
      pathConfig.draftPullRequest ?? defaultConfig.draftPullRequest,
    prerelease: pathConfig.prerelease ?? defaultConfig.prerelease,
    component: pathConfig.component ?? defaultConfig.component,
    packageName: pathConfig.packageName ?? defaultConfig.packageName,
    versionFile: pathConfig.versionFile ?? defaultConfig.versionFile,
    extraFiles: pathConfig.extraFiles ?? defaultConfig.extraFiles,
    includeComponentInTag:
      pathConfig.includeComponentInTag ?? defaultConfig.includeComponentInTag,
    includeVInTag: pathConfig.includeVInTag ?? defaultConfig.includeVInTag,
    includeVInReleaseName:
      pathConfig.includeVInReleaseName ?? defaultConfig.includeVInReleaseName,
    tagSeparator: pathConfig.tagSeparator ?? defaultConfig.tagSeparator,
    pullRequestTitlePattern:
      pathConfig.pullRequestTitlePattern ??
      defaultConfig.pullRequestTitlePattern,
    pullRequestHeader:
      pathConfig.pullRequestHeader ?? defaultConfig.pullRequestHeader,
    pullRequestFooter:
      pathConfig.pullRequestFooter ?? defaultConfig.pullRequestFooter,
    componentNoSpace:
      pathConfig.componentNoSpace ?? defaultConfig.componentNoSpace,
    separatePullRequests:
      pathConfig.separatePullRequests ?? defaultConfig.separatePullRequests,
    skipSnapshot: pathConfig.skipSnapshot ?? defaultConfig.skipSnapshot,
    initialVersion: pathConfig.initialVersion ?? defaultConfig.initialVersion,
    extraLabels: pathConfig.extraLabels ?? defaultConfig.extraLabels,
    excludePaths: pathConfig.excludePaths ?? defaultConfig.excludePaths,
    dateFormat: pathConfig.dateFormat ?? defaultConfig.dateFormat,
  };
}

/**
 * Helper to compare if a list of labels fully contains another list of labels
 * @param {string[]} expected List of labels expected to be contained
 * @param {string[]} existing List of existing labels to consider
 */
function hasAllLabels(expected: string[], existing: string[]): boolean {
  const existingSet = new Set(existing);
  for (const label of expected) {
    if (!existingSet.has(label)) {
      return false;
    }
  }
  return true;
}

function commitsAfterSha(commits: Commit[], lastReleaseSha: string) {
  if (!commits) {
    return [];
  }
  const index = commits.findIndex(commit => commit.sha === lastReleaseSha);
  if (index === -1) {
    return commits;
  }
  return commits.slice(0, index);
}

/**
 * Returns true if the release tag matches the configured component. Returns
 * true if `includeComponentInTag` is false and there is no component in the
 * tag, OR if the tag's component matches the release component.
 */
function tagMatchesConfig(
  tag: TagName,
  branchComponent?: string,
  includeComponentInTag?: boolean
): boolean {
  return (
    (includeComponentInTag && tag.component === branchComponent) ||
    (!includeComponentInTag && !tag.component)
  );
}
