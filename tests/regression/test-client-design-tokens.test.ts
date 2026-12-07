import { expect, it } from 'bun:test';
import { readFileSync } from 'fs';
import { join } from 'path';

// Ousiass 共通デザインガイド S1 / S4（Issue #3104）: test-client.html の形と線。
const html = readFileSync(join(__dirname, '../../test-client.html'), 'utf-8');

it('角丸は var(--r-*) で持ち、999px の直書きをしない（S1: ピルは --r-full）', () => {
  expect(html).not.toMatch(/border-radius:\s*999px/);
  expect(html).toContain('border-radius: var(--r-full)');
});

it('イベント行は 1px の全周の枠だけで、太い左線（4px）を使わない（S4）', () => {
  expect(html).not.toMatch(/border-left:\s*4px/);
  expect(html).toMatch(/\.event-item\s*\{[^}]*border:\s*1px solid var\(--border\);/);
});

it('イベントの種別は ::before のラベルの文字色（--event-accent）で示す', () => {
  expect(html).toMatch(/\.event-item::before\s*\{[^}]*color:\s*var\(--event-accent\);/);
});

// Ousiass 共通デザインガイド T6 / T7（Issue #3109）: 見出しの階層と、サイズ・ウェイトの置き場所。
it('セクション見出しは h1 の下の h2（h2 を飛ばして h3 にしない）（T7）', () => {
  expect(html).not.toMatch(/<h3[\s>]/);
  expect(html).toMatch(/<h2 class="events-title">コメント<\/h2>/);
  expect(html).toMatch(/<h2 class="events-title">ギフト<\/h2>/);
  expect(html).toMatch(/<h2 class="card-title">すべてのイベント<\/h2>/);
});

it('見出しのサイズ・ウェイトは役割クラスに置き、h1 / h3 の要素セレクタに置かない（T6）', () => {
  expect(html).not.toMatch(/(?:^|[\s,}])(?:\.[\w-]+\s+)?h[1-3]\s*\{/m);
  expect(html).toMatch(/<h1 class="page-title">/);
  expect(html).toMatch(/\.page-title\s*\{[^}]*font-weight:\s*600;/);
  expect(html).toMatch(/\.events-title\s*\{[^}]*font-weight:\s*600;/);
});

// Ousiass 共通デザインガイド I1 / I2（Issue #3111）: アイコンは線画（stroke 1.5・fill none・24 基準）、空状態は 48px 以下。
it('インライン SVG は 24 基準の線画（stroke 1.5・fill none）で、塗りの 20 基準を使わない（I1 / I2）', () => {
  expect(html).not.toContain('viewBox="0 0 20 20"');
  expect(html).not.toContain('fill="currentColor"');
  expect(html).not.toContain('fill-rule=');
  const svgTags = html.match(/<svg\b[^>]*>/g) ?? [];
  expect(svgTags.length).toBe(5);
  for (const tag of svgTags) {
    expect(tag).toContain('viewBox="0 0 24 24"');
    expect(tag).toContain('fill="none"');
    expect(tag).toContain('stroke="currentColor"');
    expect(tag).toContain('stroke-width="1.5"');
  }
});

it('空状態のアイコンは 32px（48px 以下）（I2）', () => {
  expect(html).toMatch(/\.empty-state svg\s*\{[^}]*width:\s*32px;[^}]*height:\s*32px;/);
});

// Ousiass 共通デザインガイド T2（Issue #3115）: 本文に UA 既定の 700（<strong>）を使わない。
it('本文に <strong> を使わない（T2）', () => {
  expect(html).not.toMatch(/<strong[\s>]/);
});

// Ousiass 共通デザインガイド O3（Issue #3120）: 検証・接続エラーは native ダイアログではなくインラインアラートに出す。
it('window.alert を使わず、role="alert" のインラインアラートに danger トークンで出す（O3）', () => {
  expect(html).not.toMatch(/\balert\(/);
  expect(html).toMatch(/<div class="form-alert" id="formAlert" role="alert" hidden>/);
  expect(html).toMatch(/\.form-alert\s*\{[^}]*border:\s*1px solid color-mix\(in srgb, var\(--danger\) 40%, transparent\);/);
  expect(html).toMatch(/\.form-alert\s*\{[^}]*background:\s*color-mix\(in srgb, var\(--danger\) 10%, transparent\);/);
  expect(html).toMatch(/\.form-alert\s*\{[^}]*color:\s*var\(--danger\);/);
  expect(html).toContain("showFormAlert('TikTok Live URLとSession IDを入力してください')");
  expect(html).toContain("showFormAlert('接続に失敗しました: ' + error.message)");
});

// Ousiass 共通デザインガイド M3 / M4（Issue #3125）: ボタン押下のリップルは管理画面の v-press-ripple / .press-ripple と同じ。
it('ボタンは押下リップルのホスト（position: relative・overflow: hidden）で、円は 280ms ease-out（M4）', () => {
  expect(html).toMatch(/--motion-slow:\s*280ms;/);
  expect(html).toMatch(/\bbutton\s*\{[^}]*position:\s*relative;[^}]*overflow:\s*hidden;/);
  expect(html).toMatch(/\.press-ripple\s*\{[^}]*animation:\s*press-ripple var\(--motion-slow\) var\(--ease-out\);/);
  expect(html).toMatch(/@keyframes press-ripple\s*\{\s*from\s*\{[^}]*opacity:\s*0\.2;[^}]*scale\(0\)[^}]*\}\s*to\s*\{[^}]*opacity:\s*0;[^}]*scale\(1\)/);
  expect(html).toMatch(/\.press-ripple\s*\{[^}]*background:\s*currentColor;/);
});

it('リップルは pointerdown で差し込み、animationend で消す。disabled と reduced-motion では出さない（M3 / M4）', () => {
  expect(html).toContain("document.addEventListener('pointerdown'");
  expect(html).toContain("ripple.addEventListener('animationend', () => ripple.remove(), { once: true });");
  expect(html).toContain('host.disabled');
  expect(html).toContain("matchMedia('(prefers-reduced-motion: reduce)').matches");
});

// Ousiass 共通デザインガイド S5（Issue #3133）: --bp-md 768 は「md 以上がデスクトップ側」。1 カラム化は 768px 未満で、ガターの min-width: 768px と重ならない。
it('1 カラム化は max-width: 767.98px で、ガターの min-width: 768px と境界が重ならない（S5）', () => {
  expect(html).toContain('@media (min-width: 768px)');
  expect(html).toContain('@media (max-width: 767.98px)');
  expect(html).not.toMatch(/@media \(max-width:\s*768px\)/);
});
