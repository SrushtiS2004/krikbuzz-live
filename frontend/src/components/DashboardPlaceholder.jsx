export default function DashboardPlaceholder({ user, onLogout }) {
  return (
    <section className="card" aria-labelledby="dashboard-heading">
      <div className="dashboard-header">
        <div>
          <h2 id="dashboard-heading" className="card-title">
            Welcome, {user.name}
          </h2>
          <p className="card-subtitle">{user.email}</p>
        </div>

        <div className="dashboard-meta">
          <span
            className={`role-badge ${
              user.role === 'ADMIN' ? 'role-admin' : 'role-fan'
            }`}
          >
            {user.role}
          </span>
          <button
            type="button"
            className="secondary-button"
            onClick={onLogout}
          >
            Log Out
          </button>
        </div>
      </div>

      <div className="placeholder-grid">
        <article className="placeholder-tile">
          <h3>Live Scoreboard</h3>
          <p>
            Ball-by-ball score, run rate, and WebSocket replay arriving in the
            next phase.
          </p>
        </article>
        <article className="placeholder-tile">
          <h3>Over Predictions</h3>
          <p>
            Predict runs per over (0-5, 6-10, 11+) and climb the live fan
            leaderboard.
          </p>
        </article>
        <article className="placeholder-tile">
          <h3>Fan Chat &amp; AI Match Q&amp;A</h3>
          <p>
            Moderated real-time chat and grounded AI answers from stored match
            data.
          </p>
        </article>
      </div>
    </section>
  );
}
