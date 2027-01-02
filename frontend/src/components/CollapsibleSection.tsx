import { memo, useCallback, useId, useState } from "react";
import { ChevronDownIcon } from "./UiIcons.tsx";

interface CollapsibleSectionProps {
  title: string;
  icon: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}

export const CollapsibleSection = memo(function CollapsibleSection({
  title,
  icon,
  defaultOpen = false,
  children,
}: CollapsibleSectionProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const id = useId();
  const buttonId = `${id}-trigger`;
  const contentId = `${id}-content`;

  const toggle = useCallback(() => {
    setIsOpen((prev) => !prev);
  }, []);

  return (
    <div className="rounded-xl border border-[var(--color-border-light)] glass-card overflow-hidden">
      <h3 className="m-0">
        <button
          id={buttonId}
          type="button"
          onClick={toggle}
          aria-expanded={isOpen}
          aria-controls={isOpen ? contentId : undefined}
          className={`w-full min-h-11 lg:min-h-0 flex items-center gap-2.5 px-3.5 py-2.5 text-left hover:bg-[var(--color-surface-hover)] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-accent)] ${
            isOpen ? "rounded-t-xl" : "rounded-xl"
          }`}
        >
          <span className="text-[var(--color-text-tertiary)] shrink-0" aria-hidden="true">
            {icon}
          </span>
          <span className="text-[12px] font-semibold text-[var(--color-text-secondary)] flex-1">
            {title}
          </span>
          <ChevronDownIcon
            className={`h-3.5 w-3.5 text-[var(--color-text-tertiary)] transition-transform duration-200 shrink-0 ${
              isOpen ? "rotate-180" : ""
            }`}
          />
        </button>
      </h3>

      {isOpen && (
        <div
          id={contentId}
          role="region"
          aria-labelledby={buttonId}
          className="animate-fade-in border-t border-[var(--color-border-light)] px-3.5 py-3"
        >
          {children}
        </div>
      )}
    </div>
  );
});
