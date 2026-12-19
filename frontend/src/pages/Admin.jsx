import { useState, useEffect } from 'react';
import {
  ShieldCheck,
  ArrowLeft,
  RefreshCw,
  TrendingUp,
  Loader2,
  CheckCircle2,
  AlertCircle
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import API from '../services/api';
import { toLocalIsoDateString, formatINR } from '../utils/historyTotals';

export default function Admin() {
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuth();
  const isAdmin = isAuthenticated && user?.role === 'admin';

  const [goldRate, setGoldRate] = useState('');
  const [silverRate, setSilverRate] = useState('');
  const [loading, setLoading] = useState(false);
  const [syncLoading, setSyncLoading] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [marketData, setMarketData] = useState(null);

  const fetchLatestRates = async () => {
    try {
      const res = await API.get('/rates');
      if (res.data.success) {
        setMarketData(res.data);
        setGoldRate(res.data.goldRate || '');
        setSilverRate(res.data.silverRate || '');
      }
    } catch {
      // ignore error
    }
  };

  useEffect(() => {
    if (!isAdmin) return;
    const loadInitialRates = async () => {
      try {
        const res = await API.get('/rates');
        if (res.data.success) {
          setMarketData(res.data);
          setGoldRate(res.data.goldRate || '');
          setSilverRate(res.data.silverRate || '');
        }
      } catch {
        // ignore error
      }
    };
    loadInitialRates();
  }, [isAdmin]);

  const handleManualSubmit = async (e) => {
    e.preventDefault();
    if (!isAdmin) return;

    const parsedGold = parseFloat(goldRate);
    const parsedSilver = parseFloat(silverRate);
    if (!Number.isFinite(parsedGold) || parsedGold <= 0 || !Number.isFinite(parsedSilver) || parsedSilver <= 0) {
      setMessage({ type: 'error', text: 'Please enter valid positive rates for both gold and silver.' });
      return;
    }

    setLoading(true);
    setMessage({ type: '', text: '' });
    const today = toLocalIsoDateString();
    try {
      await API.post('/admin/update-rates-manual', {
        date: today,
        goldRatePerGram: parsedGold,
        silverRatePerGram: parsedSilver
      });
      setMessage({ type: 'success', text: 'Rates Published Successfully' });
      fetchLatestRates();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err.response?.data?.message || 'Failed to update'
      });
    }
    setLoading(false);
  };

  const handleSync = async () => {
    if (!isAdmin) return;
    setSyncLoading(true);
    setMessage({ type: '', text: '' });
    try {
      await API.post('/admin/update-rates');
      setMessage({ type: 'success', text: 'Synced' });
      fetchLatestRates();
    } catch (err) {
      setMessage({
        type: 'error',
        text: err.response?.data?.message || 'Market Not Ready'
      });
    }
    setSyncLoading(false);
  };

  if (!isAdmin) {
    return null;
  }

  return (
    <div style={{ flex: 1, minHeight: '100%', width: '100%', background: '#09090b', color: '#f4f4f5', display: 'flex', flexDirection: 'column', overflowY: 'auto', alignItems: 'center', paddingBottom: '3rem' }}>

      {/* HEADER */}
      <div style={{ width: '100%', borderBottom: '1px solid #18181b', background: '#0c0c0e', display: 'flex', justifyContent: 'center', alignItems: 'center', padding: '1rem 0' }}>
        <div style={{ width: '100%', maxWidth: '900px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0 1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <ShieldCheck size={24} color="#10b981" />
            <h1 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0 }}>Admin Dashboard</h1>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => navigate('/')} style={{ borderRadius: '6px', fontSize: '0.8rem' }}>
            <ArrowLeft size={14} /> Exit
          </button>
        </div>
      </div>

      {/* MAIN CONTENT */}
      <div style={{ width: '100%', maxWidth: '900px', padding: 'clamp(1rem, 3vw, 2rem)' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '25px' }}>

          {/* STATUS BAR */}
          <div style={{ background: '#0c0c0e', padding: '15px 20px', borderRadius: '12px', border: '1px solid #18181b', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <p style={{ margin: 0, fontSize: '0.65rem', color: '#52525b', fontWeight: 800, letterSpacing: '1px' }}>
                MARKET STATE ({syncLoading ? 'REFRESHING...' : (marketData?.hijriDate || '...')})
              </p>
              <div style={{ display: 'flex', gap: '20px', marginTop: '5px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#a1a1aa' }}>GOLD: <span style={{ color: '#10b981' }}>{syncLoading ? '...' : (marketData?.goldRate ? formatINR(marketData.goldRate) : '--')}</span></span>
                <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#a1a1aa' }}>SILVER: <span style={{ color: '#10b981' }}>{syncLoading ? '...' : (marketData?.silverRate ? formatINR(marketData.silverRate) : '--')}</span></span>
              </div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={handleSync} disabled={syncLoading} style={{ fontSize: '0.75rem', gap: '6px', background: '#18181b' }}>
              {syncLoading ? <Loader2 size={12} className="spinning" /> : <RefreshCw size={12} />} Auto-Sync
            </button>
          </div>

          {/* INPUT BLOCKS */}
          <form onSubmit={handleManualSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '25px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '20px' }}>
              {/* GOLD BLOCK */}
              <div style={{ background: '#121214', padding: '25px 20px', borderRadius: '18px', border: '1px solid #18181b', textAlign: 'center' }}>
                <div style={{ width: '40px', height: '40px', background: 'rgba(234, 179, 8, 0.05)', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>
                  <TrendingUp size={20} color="#eab308" />
                </div>
                <label htmlFor="admin-gold-rate" style={{ display: 'block', fontSize: '0.7rem', fontWeight: 800, color: '#52525b', marginBottom: '12px', letterSpacing: '1px' }}>TODAY&apos;S GOLD RATE (1G)</label>
                <div style={{ position: 'relative', width: '100%', maxWidth: '240px', margin: '0 auto' }}>
                  <span style={{ position: 'absolute', left: '15px', top: '50%', transform: 'translateY(-50%)', fontWeight: 800, color: '#3f3f46' }}>₹</span>
                  <input
                    id="admin-gold-rate"
                    type="number"
                    step="0.01"
                    value={goldRate}
                    onChange={(e) => setGoldRate(e.target.value)}
                    required
                    placeholder="0.00"
                    style={{ width: '100%', height: '50px', background: '#09090b', border: '1px solid #18181b', borderRadius: '12px', color: '#fff', fontSize: '1.4rem', textAlign: 'center', fontWeight: 800 }}
                  />
                </div>
              </div>

              {/* SILVER BLOCK */}
              <div style={{ background: '#121214', padding: '25px 20px', borderRadius: '18px', border: '1px solid #18181b', textAlign: 'center' }}>
                <div style={{ width: '40px', height: '40px', background: 'rgba(161, 161, 170, 0.05)', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 12px' }}>
                  <TrendingUp size={20} color="#a1a1aa" />
                </div>
                <label htmlFor="admin-silver-rate" style={{ display: 'block', fontSize: '0.7rem', fontWeight: 800, color: '#52525b', marginBottom: '12px', letterSpacing: '1px' }}>TODAY&apos;S SILVER RATE (1G)</label>
                <div style={{ position: 'relative', width: '100%', maxWidth: '240px', margin: '0 auto' }}>
                  <span style={{ position: 'absolute', left: '15px', top: '50%', transform: 'translateY(-50%)', fontWeight: 800, color: '#3f3f46' }}>₹</span>
                  <input
                    id="admin-silver-rate"
                    type="number"
                    step="0.01"
                    value={silverRate}
                    onChange={(e) => setSilverRate(e.target.value)}
                    required
                    placeholder="0.00"
                    style={{ width: '100%', height: '50px', background: '#09090b', border: '1px solid #18181b', borderRadius: '12px', color: '#fff', fontSize: '1.4rem', textAlign: 'center', fontWeight: 800 }}
                  />
                </div>
              </div>
            </div>

            {/* ACTION BUTTON */}
            <div style={{ textAlign: 'center' }}>
              <button className="btn btn-primary" style={{ padding: '14px 2.5rem', fontSize: '0.95rem', fontWeight: 800, borderRadius: '12px' }} disabled={loading}>
                {loading ? <Loader2 className="spinning" size={18} /> : 'Publish New Rates'}
              </button>
              {message.text && (
                <div style={{ marginTop: '16px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', color: message.type === 'error' ? '#f43f5e' : '#10b981', fontWeight: 700, fontSize: '0.875rem' }}>
                  {message.type === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />} {message.text}
                </div>
              )}
            </div>
          </form>

          {/* NISAB PREVIEW */}
          <div style={{ padding: '16px 0', borderTop: '1px solid #18181b', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', color: '#52525b', fontWeight: 800, letterSpacing: '1px' }}>PREDICTED NISAB</span>
            <span style={{ fontSize: '1.65rem', fontWeight: 900, color: '#10b981' }}>
              {formatINR((parseFloat(silverRate) || 0) * 612.36, { decimals: 2 })}
            </span>
          </div>

        </div>
      </div>
    </div>
  );
}
