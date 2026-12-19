import { useState, useEffect, useCallback } from 'react';
import {
  Wallet, TrendingUp, Calendar, ArrowUpRight,
  BookOpen, Loader2, Trash2, Bell, X, AlertCircle
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import Marquee from '../components/Marquee';
import { getZakatHistory, deleteZakatRecord } from '../services/api';
import {
  computeHistoryTotals,
  getLastCalculatedDisplay,
  formatDateOnlyDisplay,
  parseDateOnlyToLocalNoon,
  formatINR
} from '../utils/historyTotals';
import '../styles/Dashboard.css';

/**
 * Dashboard — reads live calculation history from MongoDB.
 *
 * Features:
 *  • GET /api/zakat/history on mount → populate history list & stat cards
 *  • DELETE /api/zakat/:id → remove record from UI only after confirmed backend deletion
 *  • Notification banner if any record's nextDueDateGregorian ≤ today
 *  • Navigation buttons to Calculate Zakat and Missed Zakat pages
 */
export default function Dashboard() {
  const navigate = useNavigate();

  /* ── HISTORY STATE ── */
  const [history, setHistory]         = useState([]);
  const [loading, setLoading]         = useState(true);
  const [deleteId, setDeleteId]       = useState(null);   // id currently being deleted
  const [notification, setNotification] = useState(null); // string | null
  const [historyError, setHistoryError] = useState('');   // load or delete failure feedback

  /* ── DERIVED STAT TOTALS (computed from history without double-counting missed wealth) ── */
  const { totalZakat: totalPayable, totalWealth } = computeHistoryTotals(history);

  const getFormattedDate = (record) => {
    if (!record || !record.createdAt) {
      return 'Not calculated yet';
    }
    const d = new Date(record.createdAt);
    if (Number.isNaN(d.getTime())) {
      return 'Not calculated yet';
    }
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    const time = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    return `${day}-${month}-${year} • ${time}`;
  };

  const convertNumerals = (str) => {
    if (!str) return '';
    const numerals = {
      '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
      '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'
    };
    return str.split('').map(char => numerals[char] || char).join('');
  };

  const lastCalc = getLastCalculatedDisplay(history);

  /* ═══════════════════════════════════════════════════
     NOTIFICATION CHECK
     Fires if any record's nextDueDateGregorian is today or in the past.
  ═══════════════════════════════════════════════════ */
  const checkNotifications = useCallback((records) => {
    const now = new Date();
    const overdue = records.find(r => {
      if (!r.nextDueDateGregorian) return false;
      const cleanDate = convertNumerals(r.nextDueDateGregorian);
      const due = parseDateOnlyToLocalNoon(cleanDate);
      return due !== null && due <= now;
    });
    if (overdue) {
      const cleanDate = convertNumerals(overdue.nextDueDateGregorian);
      const fmt = formatDateOnlyDisplay(cleanDate) || cleanDate;

      setNotification(
        `🚨 Your Zakat cycle has completed! Your Hawl anniversary was ${fmt}. Please recalculate your current wealth.`
      );
    }
  }, []);

  /* ═══════════════════════════════════════════════════
     LOAD HISTORY — live backend source of truth (never masks errors with stale cache)
  ═══════════════════════════════════════════════════ */
  const loadHistory = useCallback(async () => {
    setLoading(true);
    setHistoryError('');
    try {
      const records = await getZakatHistory();
      const list = Array.isArray(records) ? records : [];
      setHistory(list);
      checkNotifications(list);
    } catch (err) {
      setHistory([]);
      setHistoryError(
        err.response?.data?.message || 'Unable to load calculation history from the server. Please check your connection and try again.'
      );
    } finally {
      setLoading(false);
    }
  }, [checkNotifications]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  /* ═══════════════════════════════════════════════════
     DELETE RECORD — remove from UI only after backend confirms
  ═══════════════════════════════════════════════════ */
  const handleDelete = async (record) => {
    if (deleteId) return;
    const id = record._id || record.id;
    setDeleteId(id);
    setHistoryError('');

    try {
      if (record._id) {
        await deleteZakatRecord(record._id);
      }
      setHistory(prev => prev.filter(r => (r._id || r.id) !== id));
    } catch (err) {
      setHistoryError(
        err.response?.data?.message || 'Failed to delete calculation record from the server. The record has been preserved.'
      );
    } finally {
      setDeleteId(null);
    }
  };

  /* ═══════════════════════════════════════════════════
     RENDER
  ═══════════════════════════════════════════════════ */
  return (
    <div className="dash fade-up">

      {/* ══ NOTIFICATION BANNER (Hawl due alert) ══ */}
      {notification && (
        <div className="dash__hawl-alert fade-in">
          <div className="dash__hawl-icon-wrap">
            <Bell size={24} color="#f59e0b" />
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h3 style={{ margin: 0, color: '#f59e0b', fontSize: '1.05rem', fontWeight: 700 }}>Hawl Cycle Complete!</h3>
            <p style={{ margin: '0.25rem 0 0', fontSize: '0.875rem', color: '#e5e7eb', wordBreak: 'break-word' }}>{notification}</p>
          </div>
          <div className="dash__hawl-actions">
            <button
              className="btn btn-primary"
              onClick={() => navigate('/current')}
              style={{ padding: '0.5rem 1.1rem', fontSize: '0.85rem' }}
            >
              Calculate Now
            </button>
            <button
              onClick={() => setNotification(null)}
              className="dash__notif-close"
              aria-label="Dismiss notification"
            >
              <X size={20} />
            </button>
          </div>
        </div>
      )}

      {/* ══ ROW 1 — Hero Header ══ */}
      <header className="dash__hero">
        <div>
          <h1 className="dash__heading">
            ZAKAT<br />CALCULATOR
          </h1>
          <p className="dash__sub">
            Track, calculate, and purify your wealth — in one place.
          </p>
        </div>
        <button className="btn-primary" onClick={() => navigate('/current')}>
          Calculate Now <ArrowUpRight size={16} />
        </button>
      </header>

      {/* ══ ROW 2 — Stat Cards (3 columns) ══ */}
      <section className="dash__stats-grid">

        <div className="stat-card">
          <div className="stat-card__icon">
            <Wallet size={20} style={{ color: '#f59e0b' }} />
          </div>
          <p className="stat-card__label">Total Payable Zakat</p>
          <h2 className="stat-card__value">{formatINR(totalPayable)}</h2>
          <p className="stat-card__note">2.5% of total wealth</p>
        </div>

        <div className="stat-card">
          <div className="stat-card__icon">
            <TrendingUp size={20} style={{ color: '#10b981' }} />
          </div>
          <p className="stat-card__label">Total Wealth Assessed</p>
          <h2 className="stat-card__value">{formatINR(totalWealth)}</h2>
          <p className="stat-card__note">Cash + Gold + Silver</p>
        </div>

        <div className="stat-card">
          <div className="stat-card__icon">
            <Calendar size={20} style={{ color: '#a78bfa' }} />
          </div>
          <p className="stat-card__label">Last Calculated</p>
          <h2 className="stat-card__value stat-card__value--sm">{lastCalc}</h2>
          <p className="stat-card__note">Most recent entry</p>
        </div>

      </section>

      {/* ══ ROW 3 — Bottom grid (2 columns) ══ */}
      <div className="dash__bottom-grid">

        {/* ── LEFT: Recent Calculations History ── */}
        <div className="dash__recent">
          <div className="dash__section-row">
            <h3 className="dash__section-title">Recent Calculations</h3>
            <button
              className="dash__nav-btn"
              onClick={() => navigate('/missed')}
            >
              Missed Zakat →
            </button>
          </div>

          {/* History load/delete error */}
          {historyError && (
            <div
              role="alert"
              style={{
                background: 'rgba(239, 68, 68, 0.1)',
                border: '1px solid rgba(239, 68, 68, 0.35)',
                borderRadius: '10px',
                padding: '0.75rem 1rem',
                marginBottom: '0.85rem',
                color: '#fca5a5',
                fontSize: '0.84rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap'
              }}
            >
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <AlertCircle size={16} color="#ef4444" />
                {historyError}
              </span>
              <button
                type="button"
                className="dash__nav-btn"
                onClick={loadHistory}
                style={{ fontSize: '0.78rem' }}
              >
                Retry
              </button>
            </div>
          )}

          {/* Loading spinner */}
          {loading && (
            <div className="dash__loading">
              <Loader2 size={20} className="spinning" style={{ color: '#f59e0b' }} />
              <span>Fetching from database...</span>
            </div>
          )}

          {/* Empty state */}
          {!loading && !historyError && history.length === 0 && (
            <div className="dash__empty">
              <p>No calculations yet.</p>
              <p>
                Click{' '}
                <em onClick={() => navigate('/current')} style={{ cursor:'pointer', color:'#9ca3af' }}>
                  Calculate Now
                </em>{' '}
                to get started.
              </p>
            </div>
          )}

          {/* History list with delete */}
          {!loading && history.length > 0 && (
            <div className="recent-calculations-list">
              <ul className="dash__history-list">
                {history.slice(0, 6).map(record => {
                  const id = record._id || record.id;
                  return (
                    <li key={id} className="dash__history-item">
                      <span className="dash__history-dot" />
                      <div className="dash__history-body">
                        <p className="dash__history-label">
                          {record.type || 'Zakat'}
                          {record.nextDueDateGregorian && (
                            <span className="dash__due-badge">
                              Due: {formatDateOnlyDisplay(convertNumerals(record.nextDueDateGregorian))}
                            </span>
                          )}
                        </p>
                        <p className="dash__history-value">
                          <span style={{ color: '#f59e0b' }}>
                            {formatINR(record.zakatAmount || 0)}
                          </span>
                          <span className="dash__history-date">
                            {getFormattedDate(record)}
                          </span>
                        </p>
                      </div>
                      {/* Delete button */}
                      <button
                        className="dash__delete-btn"
                        onClick={() => handleDelete(record)}
                        disabled={deleteId === id}
                        aria-label="Delete record"
                        title="Delete this record"
                      >
                        {deleteId === id
                          ? <Loader2 size={14} className="spinning" />
                          : <Trash2 size={14} />
                        }
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>

        {/* ── RIGHT: Image + Quote card ── */}
        <div
          className="dash__quote-card"
          style={{ backgroundImage: `url('https://plus.unsplash.com/premium_photo-1678556964714-39b99891ff05?q=80&w=1170&auto=format&fit=crop&ixlib=rb-4.1.0&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D')` }}
        >
          <div className="dash__quote-overlay">
            <BookOpen size={22} style={{ color: '#f59e0b' }} />
            <p className="dash__quote-text">
              "Take from their wealth a charity by which you purify them
              and cause them increase..."
            </p>
            <span className="dash__quote-source">— Quran 9:103</span>
          </div>
        </div>

      </div>

      {/* ══ MARQUEE — full width, outside the grid ══ */}
      <Marquee />

    </div>
  );
}
