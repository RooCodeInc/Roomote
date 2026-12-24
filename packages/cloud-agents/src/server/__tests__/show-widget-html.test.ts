import { sanitizeWidgetHtml } from '../show-widget';

describe('widget HTML parser compatibility', () => {
  it('preserves supported markup while removing executable content', async () => {
    const html = await sanitizeWidgetHtml(
      '<section><h2>Résumé &amp; notes</h2><script>alert(1)</script>' +
        '<p onclick="alert(1)">Ready <strong>now</strong></p></section>',
    );

    expect(html).toContain('<h2>Résumé &amp; notes</h2>');
    expect(html).toContain('<p>Ready <strong>now</strong></p>');
    expect(html).not.toMatch(/script|onclick|alert/);
  });

  it('accepts consecutive lone low surrogates without crashing the parser', async () => {
    const html = await sanitizeWidgetHtml('<p>before\udc00\udc00after</p>');

    expect(html).toContain('before');
    expect(html).toContain('after');
  });
});
