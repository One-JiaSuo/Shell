import { useRef, type MouseEvent } from "react";

// 只有按下与松开都落在遮罩本身才关闭；浮层内选字拖到遮罩松手不误关
export function useMaskDismiss(onClose: () => void) {
  const armed = useRef(false);
  return {
    onMouseDown: (e: MouseEvent<HTMLDivElement>) => {
      armed.current = e.target === e.currentTarget;
    },
    onMouseUp: (e: MouseEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) armed.current = false;
    },
    onClick: (e: MouseEvent<HTMLDivElement>) => {
      if (armed.current && e.target === e.currentTarget) onClose();
      armed.current = false;
    },
  };
}
