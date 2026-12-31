import clsx from "clsx";
import { useMemo } from "react";

import { Button, Empty, Spinner } from "../ui";

import "./editor.scss";

import { SlideThumbnail } from "./SlideThumbnail";
import { useClock, useTalk } from "./talk";

/** changes the slides from the presenter's phone */
const RemotePage = ({ code }: { code: string }) => {
  const state = useTalk(
    useMemo(
      () => ({
        url: `/api/public?remote=${code}`,
        auth: { remote: code },
        access: { remote: code },
      }),
      [code],
    ),
  );
  const { scene, talk, slides, slide, index, files } = state;
  const clock = useClock(talk?.startedAt);

  if (state.ended || state.error || state.lostAccess) {
    return (
      <Empty title="The presentation has ended">
        <p>Start it again on your computer, then scan the new code.</p>
      </Empty>
    );
  }
  if (!scene || !talk || !slide) {
    return <Spinner />;
  }
  const background = scene.appState.viewBackgroundColor;
  return (
    <main className="remote">
      <header>
        <b>{scene.name}</b>
        <time>{clock}</time>
      </header>
      <SlideThumbnail
        slide={slide}
        files={files}
        background={background}
        size={900}
      />
      <p>
        Slide {index + 1}/{slides.length}
        {slide.steps.length > 0 && ` · step ${talk.step}/${slide.steps.length}`}
      </p>
      <div className="remote__notes">{slide.data.notes || "No notes"}</div>
      <div className="remote__strip">
        {slides.map((item, i) => (
          <button
            key={item.frame.id}
            type="button"
            aria-label={`Go to ${item.name}`}
            className={clsx(i === index && "is-active")}
            onClick={() => state.go(i)}
          >
            <SlideThumbnail
              slide={item}
              files={files}
              background={background}
              size={180}
            />
          </button>
        ))}
      </div>
      <footer>
        <Button aria-label="Previous" onClick={state.previous}>
          ←
        </Button>
        <Button aria-label="Next" variant="primary" onClick={state.next}>
          →
        </Button>
      </footer>
    </main>
  );
};

export default RemotePage;
