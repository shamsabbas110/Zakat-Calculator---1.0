import { Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Loader2, ShieldAlert, ArrowLeft } from 'lucide-react';

export default function ProtectedRoute({ children, requireAdmin = false }) {
  const { isAuthenticated, user, loading } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();

  if (loading) {
    return (
      <div style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        height: '80vh',
        gap: '1rem'
      }}>
        <Loader2 className="spinning" size={42} style={{ color: '#f59e0b' }} />
        <p style={{ color: '#9ca3af', fontSize: '0.9rem' }}>Verifying your session...</p>
      </div>
    );
  }

  if (!isAuthenticated) {
    // Redirect to login page and remember current location for post-login redirect
    return <Navigate to="/auth" state={{ from: location }} replace />;
  }

  if (requireAdmin && user?.role !== 'admin') {
    return (
      <div style={{
        flex: 1,
        minHeight: '100%',
        width: '100%',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1.5rem'
      }}>
        <div className="glass-card" style={{
          width: '100%',
          maxWidth: '420px',
          textAlign: 'center',
          padding: '2.25rem 1.75rem',
          borderColor: 'rgba(239, 68, 68, 0.35)'
        }}>
          <div style={{
            width: '56px',
            height: '56px',
            borderRadius: '1rem',
            background: 'rgba(239, 68, 68, 0.12)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            margin: '0 auto 1.25rem'
          }}>
            <ShieldAlert size={28} color="#ef4444" />
          </div>
          <h2 style={{ fontSize: '1.35rem', fontWeight: 700, marginBottom: '0.5rem', color: '#fff' }}>
            Access Denied
          </h2>
          <p style={{ color: '#9ca3af', fontSize: '0.875rem', marginBottom: '1.5rem', lineHeight: 1.55 }}>
            Administrator privileges are required to view the Admin Dashboard.
          </p>
          <button
            type="button"
            className="btn btn-primary w-full"
            onClick={() => navigate('/', { replace: true })}
          >
            <ArrowLeft size={16} /> Back to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return children;
}
