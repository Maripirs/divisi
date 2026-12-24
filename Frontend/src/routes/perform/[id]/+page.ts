import type { PageLoad } from './$types';

// Scores are engraved in the browser, and the page must open without a
// network: the set list itself is fetched by the page (`data/+server.ts`).
export const ssr = false;

export const load: PageLoad = ({ params }) => ({ id: params.id });
