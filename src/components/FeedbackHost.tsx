import { useEffect, useRef, useState } from "react";
import {
  dismissFeedback,
  getFeedbacks,
  subscribeFeedback,
  type FeedbackItem,
} from "../lib/feedback";

function Toast({ item }: { item: FeedbackItem }) {
  const [paused, setPaused] = useState(false);
  const left = useRef(item.ms);

  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const t = window.setTimeout(() => dismissFeedback(item.id), left.current);
    return () => {
      window.clearTimeout(t);
      left.current = Math.max(60, left.current - (Date.now() - started));
    };
  }, [paused, item.id]);

  return (
    <div
      className={`fb-toast ${item.severity}`}
      role={item.severity === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onClick={() => {
        if (!item.action) dismissFeedback(item.id);
      }}
    >
      <span className="fb-msg">{item.msg}</span>
      {item.action && (
        <button
          className="fb-action"
          onClick={(e) => {
            e.stopPropagation();
            item.action?.onRun();
            dismissFeedback(item.id);
          }}
        >
          {item.action.label}
        </button>
      )}
    </div>
  );
}

export default function FeedbackHost() {
  const [items, setItems] = useState<FeedbackItem[]>(getFeedbacks);

  useEffect(
    () => subscribeFeedback(() => setItems([...getFeedbacks()])),
    [],
  );

  if (items.length === 0) return null;
  return (
    <div className="fb-host">
      {items.map((it) => (
        <Toast key={it.id} item={it} />
      ))}
    </div>
  );
}
