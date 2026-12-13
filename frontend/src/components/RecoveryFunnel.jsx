const STAGES = [
  { key: 'at_risk', label: 'Failed / At Risk', color: '#94a3b8', hint: 'Entered the pipeline' },
  { key: 'actioned', label: 'Actioned', color: '#d69e2e', hint: 'Link created or sent for approval' },
  { key: 'link_sent', label: 'Link Sent', color: '#3182ce', hint: 'Payment link delivered' },
  { key: 'recovered', label: 'Recovered', color: '#38a169', hint: 'Payment confirmed by webhook' },
];

export default function RecoveryFunnel({ funnel, title = 'Recovery Funnel' }) {
  if (!funnel) return null;
  const base = funnel.at_risk?.amount || 0;

  return (
    <div style={{ marginBottom: '28px' }}>
      <h3 style={{ fontSize: '16px', fontWeight: '700', marginBottom: '4px', color: 'var(--text)' }}>
        {title}
      </h3>
      <p style={{ fontSize: '12px', color: '#64748b', marginBottom: '14px' }}>
        Only payments confirmed by a Razorpay webhook count as recovered.
      </p>
      <div style={{
        background: '#ffffff',
        border: '1px solid rgba(23, 79, 67, 0.1)',
        borderRadius: '12px',
        padding: '20px',
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
      }}>
        {STAGES.map((stage) => {
          const s = funnel[stage.key] || { count: 0, amount: 0 };
          const share = base > 0 ? (s.amount / base) * 100 : 0;
          return (
            <div key={stage.key}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', flexWrap: 'wrap', marginBottom: '6px' }}>
                <div>
                  <span style={{ fontSize: '13px', fontWeight: '700', color: 'var(--text)' }}>{stage.label}</span>
                  <span style={{ fontSize: '12px', color: '#94a3b8', marginLeft: '8px' }}>{stage.hint}</span>
                </div>
                <div style={{ fontSize: '13px', fontWeight: '700', color: stage.color }}>
                  {s.count} · ₹{Number(s.amount).toLocaleString('en-IN')}
                  <span style={{ color: '#64748b', fontWeight: '600', marginLeft: '8px' }}>{share.toFixed(1)}%</span>
                </div>
              </div>
              <div style={{ height: '10px', background: '#f1f5f9', borderRadius: '5px', overflow: 'hidden' }}>
                <div style={{ height: '100%', width: `${share}%`, background: stage.color, borderRadius: '5px', transition: 'width 0.5s ease' }} />
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
