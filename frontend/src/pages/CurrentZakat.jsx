import { useState, useEffect, useRef } from 'react';
import { 
  Calculator, 
  CheckCircle2, 
  Info, 
  Loader2, 
  Wallet,
  BadgeDollarSign, 
  Calendar, 
  Zap, 
  TrendingUp, 
  Landmark, 
  AlertCircle 
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import API from '../services/api';
import { formatDateOnlyDisplay, formatINR } from '../utils/historyTotals';
import '../styles/CurrentZakat.css';

export default function CurrentZakat() {
  const navigate = useNavigate();

  // --- STATE ---
  const [marketData, setMarketData] = useState(null);
  const [hasHawl, setHasHawl] = useState(true);
  const [formData, setFormData] = useState({
    netCash: '',
    goldGm: '0',
    silverGm: '0'
  });
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const submittingRef = useRef(false);
  const [initialLoading, setInitialLoading] = useState(true);
  const [error, setError] = useState('');
  const [calcError, setCalcError] = useState('');
  const [saveStatus, setSaveStatus] = useState('idle');
  const [saveError, setSaveError] = useState('');
  const [pendingSavePayload, setPendingSavePayload] = useState(null);

  // --- INITIAL LOAD: Fetch Today's Rates & Nisab ---
  useEffect(() => {
    const fetchRates = async () => {
      try {
        const res = await API.get('/rates');
        if (res.data.success) {
          setMarketData(res.data);
        } else {
          setError("Market rates are currently unavailable.");
        }
      } catch {
        setError("Connection failed. Could not reach the backend.");
      } finally {
        setInitialLoading(false);
      }
    };
    fetchRates();
  }, []);

  const handleInputChange = (e) => {
    const { name, value } = e.target;
    setFormData(prev => ({ ...prev, [name]: value }));
  };

  const saveCurrentRecord = async (payload) => {
    setSaveStatus('saving');
    setSaveError('');
    setPendingSavePayload(payload);
    try {
      await API.post('/save', payload);
      setSaveStatus('saved');
      setPendingSavePayload(null);
    } catch (saveErr) {
      console.error("Auto-save failed:", saveErr);
      setSaveStatus('error');
      setSaveError("Couldn't save to history. Please try again.");
    }
  };

  const calculateZakat = async (e) => {
    e.preventDefault();
    if (submittingRef.current || loading) return;

    const rawCash = String(formData.netCash ?? '').trim();
    const rawGold = String(formData.goldGm ?? '').trim();
    const rawSilver = String(formData.silverGm ?? '').trim();

    const parsedCash = rawCash === '' ? 0 : Number(rawCash);
    const parsedGold = rawGold === '' ? 0 : Number(rawGold);
    const parsedSilver = rawSilver === '' ? 0 : Number(rawSilver);

    if (
      !Number.isFinite(parsedCash) || parsedCash < 0 ||
      !Number.isFinite(parsedGold) || parsedGold < 0 ||
      !Number.isFinite(parsedSilver) || parsedSilver < 0
    ) {
      setCalcError('Cash, gold, and silver quantities must be non-negative numbers (0 or greater).');
      return;
    }

    submittingRef.current = true;
    setLoading(true);
    setCalcError('');
    setSaveStatus('idle');
    setSaveError('');
    setPendingSavePayload(null);
    
    try {
      const response = await API.post('/current', {
        isOneYearComplete: hasHawl,
        netCash: parsedCash,
        goldGm: parsedGold,
        silverGm: parsedSilver
      });

      if (response.data.success) {
        setResult(response.data);
        
        // --- AUTO-SAVE TO USER HISTORY (Requires JWT token handled by API interceptor) ---
        const idempotencyKey = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `curr_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
        const recordStatus = response.data.hawlStatus === 'complete'
          ? 'Zakat Due'
          : response.data.hawlStatus === 'broken'
            ? 'Hawl Broken'
            : response.data.hawlStatus === 'incomplete'
              ? (response.data.meetsNisab ? 'Meets Nisab (Hawl Incomplete)' : 'Below Nisab (Hawl Incomplete)')
              : 'Below Nisab';

        await saveCurrentRecord({
          type: 'Current Zakat',
          totalWealth: response.data.totalWealth,
          zakatAmount: response.data.zakatAmount,
          status: recordStatus,
          gregorianDate: response.data.date,
          dateCalculated: new Date().toISOString(),
          hijriDate: response.data.hijriDate,
          nextDueDateGregorian: response.data.nextDueDateGregorian,
          nextDueDateHijri: response.data.nextDueDateHijri,
          idempotencyKey,
          sourceInputs: {
            netCash: parsedCash,
            goldGm: parsedGold,
            silverGm: parsedSilver,
            isOneYearComplete: hasHawl
          }
        });
      } else {
        setCalcError(response.data.message || 'Calculation failed');
      }
    } catch (err) {
      setCalcError(err.response?.data?.message || 'Server error. Please try again.');
    } finally {
      submittingRef.current = false;
      setLoading(false);
    }
  };

  const formatEnglishDate = (isoStr) => {
    return formatDateOnlyDisplay(isoStr);
  };

  if (initialLoading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '70vh' }}>
        <Loader2 className="spinning" size={44} style={{ color: '#f59e0b' }} />
        <p style={{ marginTop: '1rem', color: 'var(--text-muted)' }}>Fetching latest market rates...</p>
      </div>
    );
  }

  if (error || !marketData) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '70vh', textAlign: 'center', padding: '1.5rem' }}>
        <AlertCircle size={56} color="#f43f5e" style={{ marginBottom: '1.25rem' }} />
        <h2 style={{ marginBottom: '0.75rem' }}>Market Sync Required</h2>
        <p style={{ color: 'var(--text-muted)', maxWidth: '400px', marginBottom: '1.5rem' }}>
          {error || "Market rates are not yet initialized for today. Please update them in the Admin Panel or try again later."}
        </p>
        <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>Try Again</button>
          <button className="btn btn-secondary" onClick={() => navigate('/')}>Back to Dashboard</button>
        </div>
      </div>
    );
  }

  return (
    <div className="calc-page-wrapper fade-in">
      
      {/* Header Section */}
      <div className="calc-header-row">
        <div>
          <h1 style={{ marginBottom: '0.4rem', fontSize: 'clamp(1.75rem, 4vw, 2.25rem)' }}>Zakat Calculator</h1>
          <p style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem', color: '#9ca3af', flexWrap: 'wrap' }}>
            <Calendar size={16} color="#f59e0b" /> 
            <span style={{ fontWeight: 600, color: '#ffffff' }}>{formatEnglishDate(marketData?.date)}</span> • <span style={{ color: '#f59e0b', fontWeight: 600 }}>{marketData?.hijriDate}</span>
          </p>
        </div>
        <button className="btn btn-secondary" onClick={() => navigate('/')}>Dashboard</button>
      </div>

      {/* Market Status Cards */}
      <div className="calc-market-grid">
        <div className="glass-card calc-market-card">
          <div style={{ padding: '0.75rem', borderRadius: '14px', background: 'rgba(245, 158, 11, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(245, 158, 11, 0.3)', flexShrink: 0 }}>
            <Wallet size={24} color="#f59e0b" />
          </div>
          <div style={{ textAlign: 'left', minWidth: 0 }}>
            <p style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Gold Rate (1g)</p>
            <h3 style={{ margin: 0, color: 'var(--text-main)', fontSize: '1.25rem' }}>
              {marketData?.goldRate ? formatINR(marketData.goldRate, { decimals: 2 }) : '--'}
            </h3>
          </div>
        </div>
        
        <div className="glass-card calc-market-card">
          <div style={{ padding: '0.75rem', borderRadius: '14px', background: 'rgba(148, 163, 184, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(148, 163, 184, 0.3)', flexShrink: 0 }}>
            <Wallet size={24} color="#94a3b8" />
          </div>
          <div style={{ textAlign: 'left', minWidth: 0 }}>
            <p style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Silver Rate (1g)</p>
            <h3 style={{ margin: 0, color: 'var(--text-main)', fontSize: '1.25rem' }}>
              {marketData?.silverRate ? formatINR(marketData.silverRate, { decimals: 2 }) : '--'}
            </h3>
          </div>
        </div>

        <div className="glass-card calc-market-card" style={{ 
          border: '1px solid #10b981',
          background: 'linear-gradient(135deg, rgba(16, 185, 129, 0.05) 0%, rgba(30, 41, 59, 0.7) 100%)'
        }}>
          <div style={{ padding: '0.75rem', borderRadius: '14px', background: 'rgba(16, 185, 129, 0.15)', display: 'flex', alignItems: 'center', justifyContent: 'center', border: '1px solid rgba(16, 185, 129, 0.3)', flexShrink: 0 }}>
            <TrendingUp size={24} color="#10b981" />
          </div>
          <div style={{ textAlign: 'left', minWidth: 0 }}>
            <p style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--text-muted)' }}>Today's Nisab</p>
            <h3 style={{ margin: 0, color: '#10b981', fontSize: '1.25rem' }}>
              {marketData?.nisab ? formatINR(marketData.nisab, { decimals: 2 }) : '--'}
            </h3>
          </div>
        </div>
      </div>

      <div className="calc-main-grid">
        
        {/* Left: Input Form */}
        <div className="glass-card" style={{ textAlign: 'left' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '1.25rem', fontSize: '1.25rem' }}>
            <Landmark size={22} color="#10b981" /> Assets Information
          </h2>
          <p className="mb-6" style={{ fontSize: '0.875rem', color: '#9ca3af' }}>
            Enter your current liquid assets below. We'll handle the conversion based on live market rates.
          </p>

          <form
            onSubmit={calculateZakat}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target?.id === 'hasHawl') {
                e.preventDefault();
              }
            }}
          >
            {calcError && (
              <div style={{ background: 'rgba(239, 68, 68, 0.1)', color: '#ef4444', padding: '0.75rem', borderRadius: '8px', marginBottom: '1rem', fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <AlertCircle size={16} /> <span>{calcError}</span>
              </div>
            )}
            <div className="input-group">
              <label htmlFor="netCash" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <BadgeDollarSign size={16} /> Total Net Cash
              </label>
              <input
                id="netCash"
                type="number"
                name="netCash"
                min="0"
                step="any"
                className="input-field"
                placeholder="₹ 0.00"
                value={formData.netCash}
                onChange={handleInputChange}
                required
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.4rem', display: 'block' }}>
                Include savings, salary, and business cash. Subtract immediate debts.
              </span>
            </div>

            <div className="calc-metals-grid">
              <div className="input-group">
                <label htmlFor="goldGm">Gold Owned (grams)</label>
                <input
                  id="goldGm"
                  type="number"
                  name="goldGm"
                  min="0"
                  step="any"
                  className="input-field"
                  placeholder="0.00g"
                  value={formData.goldGm}
                  onChange={handleInputChange}
                />
              </div>
              <div className="input-group">
                <label htmlFor="silverGm">Silver Owned (grams)</label>
                <input
                  id="silverGm"
                  type="number"
                  name="silverGm"
                  min="0"
                  step="any"
                  className="input-field"
                  placeholder="0.00g"
                  value={formData.silverGm}
                  onChange={handleInputChange}
                />
              </div>
            </div>

            <label
              htmlFor="hasHawl"
              className="toggle-group toggle-group--interactive mt-4"
              style={{ background: 'rgba(255,255,255,0.02)', cursor: 'pointer' }}
            >
              <input
                id="hasHawl"
                type="checkbox"
                form="hawl-toggle-detached"
                className="sr-only"
                checked={hasHawl}
                onChange={(e) => setHasHawl(e.target.checked)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    setHasHawl((prev) => !prev);
                  }
                }}
              />
              <span className={`checkbox-custom ${hasHawl ? 'checked' : ''}`} aria-hidden="true" />
              <span>
                <span style={{ display: 'block', margin: 0, color: 'var(--text-main)', fontWeight: 600, fontSize: '0.9rem' }}>Hawl Requirement Met?</span>
                <span style={{ display: 'block', margin: 0, fontSize: '0.75rem', color: '#9ca3af' }}>I have held this wealth for 1 full lunar year.</span>
              </span>
            </label>

            {!hasHawl && (
              <div className="warning-banner mt-4">
                <p style={{ margin: 0, fontSize: '0.85rem' }}>
                  <strong>Note:</strong> Since Hawl is not met, your Zakat obligation will be ₹0.00.
                </p>
              </div>
            )}

            <button type="submit" className="btn btn-primary w-full mt-6" disabled={loading}>
              {loading ? (
                <>
                  <Loader2 size={18} className="spinning" />
                  <span>Calculating...</span>
                </>
              ) : (
                <>
                  <Calculator size={18} />
                  <span>Calculate My Zakat</span>
                </>
              )}
            </button>
          </form>
        </div>

        {/* Right: Results / Info */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
          {result ? (
            <div className="glass-card fade-in" style={{ 
              border: result.isEligible ? '1px solid #10b981' : '1px solid #f59e0b',
              background: result.isEligible ? 'rgba(16, 185, 129, 0.05)' : 'rgba(245, 158, 11, 0.05)',
              textAlign: 'center'
            }}>
              <div style={{ marginBottom: '1.25rem' }}>
                {result.isEligible ? (
                  <CheckCircle2 size={48} color="#10b981" style={{ margin: '0 auto' }} />
                ) : (
                  <Info size={48} color="#f59e0b" style={{ margin: '0 auto' }} />
                )}
              </div>

              <h3 style={{ marginBottom: '0.5rem', fontSize: '1.2rem' }}>
                {result.isEligible
                  ? 'Zakat is Obligatory'
                  : result.hawlStatus === 'broken'
                    ? 'No Zakat Due — Hawl Cycle Broken'
                    : result.hawlStatus === 'incomplete' && result.meetsNisab
                      ? 'Wealth Meets Nisab — Hawl Incomplete'
                      : 'Wealth Below Nisab — No Zakat Due'}
              </h3>
              
              <div className="calc-result-amount" style={{ 
                color: result.isEligible ? '#10b981' : 'var(--text-muted)'
              }}>
                {formatINR(result.zakatAmount, { decimals: 2 })}
              </div>

              <div style={{ background: 'rgba(15, 23, 42, 0.5)', borderRadius: '14px', padding: '1.1rem', textAlign: 'left' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.65rem' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Total Wealth</span>
                  <span style={{ fontWeight: 600 }}>{formatINR(result.totalWealth, { decimals: 2 })}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Nisab Threshold</span>
                  <span style={{ fontWeight: 600 }}>{formatINR(result.nisab, { decimals: 2 })}</span>
                </div>
              </div>

              {saveStatus === 'error' && (
                <div role="alert" style={{ marginTop: '1rem', padding: '0.75rem 0.9rem', borderRadius: '10px', background: 'rgba(239, 68, 68, 0.12)', border: '1px solid rgba(239, 68, 68, 0.35)', color: '#fca5a5', fontSize: '0.82rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', flexWrap: 'wrap', textAlign: 'left' }}>
                  <span>{saveError || "Couldn't save to history. Please try again."}</span>
                  {pendingSavePayload && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => saveCurrentRecord(pendingSavePayload)}
                      style={{ minHeight: '32px', padding: '0.35rem 0.75rem', fontSize: '0.78rem' }}
                    >
                      Retry Save
                    </button>
                  )}
                </div>
              )}
              {saveStatus === 'saving' && (
                <p style={{ marginTop: '0.85rem', marginBottom: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>Saving to history...</p>
              )}
              {saveStatus === 'saved' && (
                <p style={{ marginTop: '0.85rem', marginBottom: 0, fontSize: '0.78rem', color: '#10b981' }}>Saved to history</p>
              )}
            </div>
          ) : (
            <div className="glass-card" style={{ 
              display: 'flex', 
              flexDirection: 'column', 
              alignItems: 'center', 
              justifyContent: 'center', 
              textAlign: 'center',
              borderStyle: 'dashed',
              background: 'transparent',
              padding: '2.5rem 1.5rem'
            }}>
              <Zap size={42} color="var(--text-muted)" style={{ opacity: 0.35, marginBottom: '0.75rem' }} />
              <h3 style={{ color: 'var(--text-muted)', fontSize: '1.1rem' }}>Ready to Calculate</h3>
              <p style={{ fontSize: '0.85rem', color: '#6b7280' }}>Enter your assets to see your obligation based on today's rates.</p>
            </div>
          )}

          <div className="glass-card" style={{ 
            background: 'rgba(245, 158, 11, 0.03)', 
            borderColor: 'rgba(245, 158, 11, 0.2)',
            textAlign: 'left'
          }}>
            <h4 style={{ color: '#f59e0b', marginBottom: '0.5rem', display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.9rem' }}>
              <Info size={16} /> How is Nisab calculated?
            </h4>
            <p style={{ fontSize: '0.8125rem', margin: 0, color: '#9ca3af', lineHeight: 1.6 }}>
              The Nisab is calculated as <strong>612.36g of Silver</strong>. 
              Today's silver rate is {marketData?.silverRate ? `${formatINR(marketData.silverRate, { decimals: 2 })}/g` : '--'}, making the threshold {marketData?.nisab ? formatINR(marketData.nisab, { decimals: 2 }) : '--'}.
            </p>
          </div>
        </div>
      </div>

    </div>
  );
}
