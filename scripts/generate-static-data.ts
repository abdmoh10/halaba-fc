import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';

async function generateStaticClubData() {
  const vite = await createViteServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });

  try {
    const mockData = await vite.ssrLoadModule('/src/data/mockData.ts');
    const clubInfo = mockData.initialClubInfo;
    const players = mockData.initialPlayers;
    const staff = mockData.initialStaff;
    const sponsors = mockData.initialSponsors;

    const corePayload = {
      schemaVersion: 1,
      clubInfo,
      players,
      staff,
      sponsors,
    };

    const canonical = JSON.stringify(corePayload);
    const hash = crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);

    const output = {
      ...corePayload,
      hash,
      source: 'static-build',
      generatedAt: new Date().toISOString(),
    };

    const outDir = path.resolve('public', 'data');
    fs.mkdirSync(outDir, { recursive: true });
    const outFile = path.join(outDir, 'club-static.json');

    // Only rewrite if content hash changed to preserve timestamps/mtimes when static data is unchanged
    let existingHash: string | null = null;
    if (fs.existsSync(outFile)) {
      try {
        const existing = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        existingHash = typeof existing?.hash === 'string' ? existing.hash : null;
      } catch {
        existingHash = null;
      }
    }

    if (existingHash === hash) {
      console.log(
        `[StaticData] public/data/club-static.json unchanged (hash=${hash}, players=${players.length}, staff=${staff.length}, sponsors=${sponsors.length}).`
      );
      return;
    }

    fs.writeFileSync(outFile, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
    console.log(
      `[StaticData] Generated public/data/club-static.json (hash=${hash}, players=${players.length}, staff=${staff.length}, sponsors=${sponsors.length}).`
    );
  } finally {
    await vite.close();
  }
}

generateStaticClubData().catch((err) => {
  console.error('[StaticData] Failed to generate static club data:', err);
  process.exit(1);
});
