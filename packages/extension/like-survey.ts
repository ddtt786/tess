/**
 * @fileoverview Surveys playentry.org's popular works for like prompts at start
 * that the extension does not skip yet, and stores the learnable ones in
 * `src/page/like-learned.ts`.
 *
 *   node packages/extension/like-survey.ts [--count 40] [--write] [--save DIR] [--load DIR]
 *
 * --write  add the new prompts to like-learned.ts (otherwise report only)
 * --save   keep the fetched works as DIR/<id>.json
 * --load   read works from DIR instead of the network
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SELECT_PROJECT, type EntryWork } from './src/page/entry-project.ts';
import { LEARNED_PROMPTS } from './src/page/like-learned.ts';
import { renderLearned, survey } from './like-learn.ts';

const SITE = 'https://playentry.org';
const LEARNED_FILE = fileURLToPath(new URL('./src/page/like-learned.ts', import.meta.url));

const SELECT_PROJECTS = `query SELECT_PROJECTS($ranked: Boolean, $pageParam: PageParam, $term: String, $searchType: String) {
  projectList(ranked: $ranked, pageParam: $pageParam, term: $term, searchType: $searchType) {
    list { id name }
  }
}`;

interface Session {
  token: string;
  cookie: string;
}

/** Csrf token and session cookie from the popular list page. */
async function openSession(): Promise<Session> {
  const response = await fetch(`${SITE}/project/list/popular`, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!response.ok) throw new Error(`인기 작품 화면을 열지 못했습니다 (HTTP ${response.status})`);
  const html = await response.text();
  const token = /<meta name="csrf-token" content="([^"]*)"/.exec(html)?.[1] ?? '';
  const cookie = response.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
  return { token, cookie };
}

async function graphql<T>(session: Session, name: string, query: string, variables: object): Promise<T> {
  const response = await fetch(`${SITE}/graphql/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'csrf-token': session.token,
      cookie: session.cookie,
      'user-agent': 'Mozilla/5.0',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  const body = (await response.json()) as { data?: T; errors?: Array<{ message?: string }> };
  if (body.errors?.length) throw new Error(`${name}: ${body.errors[0]?.message ?? '오류'}`);
  return body.data as T;
}

async function fetchPopular(count: number): Promise<EntryWork[]> {
  const session = await openSession();
  const { projectList } = await graphql<{ projectList: { list: Array<{ id: string; name: string }> } }>(
    session, 'SELECT_PROJECTS', SELECT_PROJECTS,
    { ranked: true, pageParam: { sort: 'ranked', display: count }, term: 'all', searchType: 'scroll' },
  );
  const works: EntryWork[] = [];
  for (const { id, name } of projectList.list.slice(0, count)) {
    try {
      const { project } = await graphql<{ project: EntryWork | null }>(session, 'SELECT_PROJECT', SELECT_PROJECT, { id, groupId: null });
      if (project) works.push(project);
      else console.warn(`건너뜀 ${id} ${name}: 작품 없음`);
    } catch (error) {
      console.warn(`건너뜀 ${id} ${name}: ${(error as Error).message}`);
    }
  }
  return works;
}

function loadWorks(dir: string): EntryWork[] {
  return fs.readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as EntryWork);
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      count: { type: 'string', default: '40' },
      write: { type: 'boolean', default: false },
      save: { type: 'string' },
      load: { type: 'string' },
    },
  });
  const count = Number(values.count);
  if (!Number.isInteger(count) || count < 1) throw new Error('--count 는 1 이상의 정수여야 합니다');

  const works = values.load ? loadWorks(values.load) : await fetchPopular(count);
  if (values.save) {
    fs.mkdirSync(values.save, { recursive: true });
    for (const work of works) fs.writeFileSync(path.join(values.save, `${work.id}.json`), JSON.stringify(work));
  }

  const { candidates, learned, rejected } = survey(works, LEARNED_PROMPTS);
  console.log(`작품 ${works.length}개, 아직 생략하지 못하는 시작 부분 좋아요 유도 ${candidates.length}곳`);
  for (const candidate of candidates) {
    const state = candidate.run ? '학습 가능' : `학습 불가 (${candidate.reason})`;
    console.log(`- ${candidate.source} 장면 ${candidate.scene} "${candidate.sceneName}": ${state}`);
    console.log(`    ${candidate.signals.slice(0, 3).join(' | ')}`);
  }
  for (const { source, hits } of rejected) {
    console.log(`제외 ${source}: 좋아요 문구 없는 장면도 건너뜀 — ${hits.join(', ')}`);
  }
  console.log(`새 유형 ${learned.length}개`);

  if (values.write && learned.length) {
    fs.writeFileSync(LEARNED_FILE, renderLearned([...LEARNED_PROMPTS, ...learned]));
    console.log(`${path.relative(process.cwd(), LEARNED_FILE)} 에 추가했습니다`);
  }
}

main().catch((error: unknown) => {
  console.error((error as Error).message);
  process.exitCode = 1;
});
