import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();
emitter.setMaxListeners(100);

export const matchEvents = {
  publishBall(matchId, payload) {
    emitter.emit(`ball:${matchId}`, payload);
  },
  onBall(matchId, listener) {
    emitter.on(`ball:${matchId}`, listener);
    return () => emitter.off(`ball:${matchId}`, listener);
  },

  publishCommentary(matchId, payload) {
    emitter.emit(`commentary:${matchId}`, payload);
  },
  onCommentary(matchId, listener) {
    emitter.on(`commentary:${matchId}`, listener);
    return () => emitter.off(`commentary:${matchId}`, listener);
  },

  publishLeaderboard(matchId, payload) {
    emitter.emit(`leaderboard:${matchId}`, payload);
  },
  onLeaderboard(matchId, listener) {
    emitter.on(`leaderboard:${matchId}`, listener);
    return () => emitter.off(`leaderboard:${matchId}`, listener);
  },

  publishChat(matchId, payload) {
    emitter.emit(`chat:${matchId}`, payload);
  },
  onChat(matchId, listener) {
    emitter.on(`chat:${matchId}`, listener);
    return () => emitter.off(`chat:${matchId}`, listener);
  },

  publishSummary(matchId, payload) {
    emitter.emit(`summary:${matchId}`, payload);
  },
  onSummary(matchId, listener) {
    emitter.on(`summary:${matchId}`, listener);
    return () => emitter.off(`summary:${matchId}`, listener);
  },
};
