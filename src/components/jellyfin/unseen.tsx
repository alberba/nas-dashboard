"use client";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, X } from "lucide-react";
import { bytes } from "@/lib/format";
import type { JellyfinLibrary, JellyfinUnseen } from "@/lib/jellyfin/types";
import { ageLabel } from "./jellyfin-format";
import { Figure, NoSummary, staleLabel } from "./library";
import shared from "./library.module.css";
import { Block, jellyfinImage, Row, Rows } from "./parts";
import styles from "./unseen.module.css";
import type { VisibleRead } from "./use-visible-read";

const SHORT_LIST = 3;

function Titles({ items }: { items: JellyfinUnseen[] }) {
  return (
    <Rows>
      {items.map((item) => (
        <Row
          key={item.id}
          image={jellyfinImage(item.imageId)}
          title={item.title}
          detail={item.addedAt ? ageLabel(item.addedAt) : "sin fecha"}
          value={bytes(item.bytes)}
        />
      ))}
    </Rows>
  );
}

function UnseenDialog({
  items,
  onClose,
}: {
  items: JellyfinUnseen[];
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={styles.dialog}
      data-unseen-dialog=""
      aria-labelledby={title}
      onClose={onClose}
      onClick={(event) => {
        // The content fills the dialog, so only the backdrop is a direct hit.
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
    >
      <header className={styles.head}>
        <h2 id={title}>Sin ver</h2>
        <span>{items.length.toLocaleString("es")}</span>
        <button
          type="button"
          aria-label="Cerrar"
          onClick={() => dialog.current?.close()}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      <div className={styles.list}>
        <Titles items={items} />
      </div>
    </dialog>
  );
}

/** «Sin ver»: what nobody has started, largest first. */
export function Unseen({ read }: { read: VisibleRead<JellyfinLibrary> }) {
  const [open, setOpen] = useState(false);
  const summary = read.ready?.state === "ready" ? read.ready : null;
  const items = summary?.unseen ?? [];
  return (
    <Block
      id="unseen"
      title="Sin ver"
      count={staleLabel(summary)}
      busy={!read.data && !read.failed}
    >
      {!summary ? (
        <NoSummary read={read} />
      ) : !items.length ? (
        <p className={shared.quiet} data-unseen-empty="">
          Nada sin ver
        </p>
      ) : (
        <>
          <Figure value={summary.unseenBytes} unit="que nadie ha visto" />
          <div className={styles.short}>
            <Titles items={items.slice(0, SHORT_LIST)} />
          </div>
          {items.length > SHORT_LIST && (
            <button
              type="button"
              className={styles.more}
              data-action="all-unseen"
              aria-haspopup="dialog"
              onClick={() => setOpen(true)}
            >
              Ver los {items.length.toLocaleString("es")}
              <ChevronRight aria-hidden="true" />
            </button>
          )}
        </>
      )}
      {open && <UnseenDialog items={items} onClose={() => setOpen(false)} />}
    </Block>
  );
}
