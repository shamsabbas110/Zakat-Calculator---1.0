import { useNavigate } from 'react-router-dom';
import { FileQuestion, ArrowLeft } from 'lucide-react';

export default function NotFound() {
  const navigate = useNavigate();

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
      <div className="glass-card fade-up" style={{
        width: '100%',
        maxWidth: '420px',
        textAlign: 'center',
        padding: '2.25rem 1.75rem',
        borderColor: 'rgba(245, 158, 11, 0.3)'
      }}>
        <div style={{
          width: '56px',
          height: '56px',
          borderRadius: '1rem',
          background: 'rgba(245, 158, 11, 0.12)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          margin: '0 auto 1.25rem'
        }}>
          <FileQuestion size={28} color="#f59e0b" />
        </div>
        <p style={{ fontSize: '0.8rem', fontWeight: 700, color: '#f59e0b', letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: '0.35rem' }}>
          404 Error
        </p>
        <h1 style={{ fontSize: '1.45rem', fontWeight: 700, marginBottom: '0.5rem', color: '#fff' }}>
          Page Not Found
        </h1>
        <p style={{ color: '#9ca3af', fontSize: '0.875rem', marginBottom: '1.5rem', lineHeight: 1.55 }}>
          The page you are looking for does not exist or has been moved.
        </p>
        <button
          type="button"
          className="btn btn-primary w-full"
          onClick={() => navigate('/', { replace: true })}
        >
          <ArrowLeft size={16} /> Return to Dashboard
        </button>
      </div>
    </div>
  );
}
