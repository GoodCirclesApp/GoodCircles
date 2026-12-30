import { describe, it, expect, vi } from 'vitest';

const sendMock = vi.fn(async (_: any) => true);
vi.mock('../services/emailService', () => ({ sendEmail: (o: any) => sendMock(o) }));

const { sendBriefingAlertEmail } = await import('../services/waitlistEmailService');

describe('meeting request alert', () => {
  it('goes to the admin and shows public input as text, never as HTML', async () => {
    process.env.CRITICAL_ALERT_TO = 'admin@example.com';
    await sendBriefingAlertEmail({ email: 'clerk@city.gov', role: 'MUNICIPAL', orgName: 'City\r\nBcc: x <img src=x>', interestArea: '<script>1</script>' });
    delete process.env.CRITICAL_ALERT_TO;
    const m = sendMock.mock.calls[0][0];
    expect(m.to).toBe('admin@example.com');
    expect(m.subject).not.toMatch(/[\r\n]/);
    expect(m.html).toContain('clerk@city.gov');
    expect(m.html).not.toContain('<script>');
    expect(m.html).not.toContain('<img src=x>');
  });
});
