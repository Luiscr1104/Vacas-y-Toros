import { useState } from 'react';
import Icon from './Icon';
import Mascot from './Mascot';

export default function Tutorial({ onDone, muted = false }: { onDone: () => void; muted?: boolean }) {
    const [revealed, setRevealed] = useState(false);
    const [videoFailed, setVideoFailed] = useState(false);
    return (
        <section className="tutorial-card paper-card" aria-labelledby="tutorial-title">
            <div className="eyebrow"><span className="status-dot" /> ESCUELITA DEL RANCHO</div>
            <h1 id="tutorial-title">Cuatro dígitos.<br /><span>Un pequeño misterio.</span></h1>
            <p>Encuentra el código secreto. No se repiten dígitos y sí, puede empezar por cero.</p>
            <figure className="tutorial-video">
                <video
                    controls playsInline preload="none" muted={muted}
                    width={1280} height={720}
                    poster="/videos/tutorial-cartoon-poster.jpg"
                    aria-label="Reglas básicas de Vacas y Toros en 12 segundos"
                    aria-describedby="tutorial-video-description"
                    onError={() => setVideoFailed(true)}
                    onCanPlay={() => setVideoFailed(false)}
                >
                    <source src="/videos/tutorial-cartoon.mp4" type="video/mp4" onError={() => setVideoFailed(true)} />
                    <track kind="captions" src="/videos/tutorial-cartoon.es.vtt" srcLang="es" label="Español" />
                    Tu navegador no puede reproducir este video. Las reglas están explicadas debajo.
                </video>
                <figcaption id="tutorial-video-description">12 segundos de cartoon · Textos en español, música y efectos. Sin reproducción automática.</figcaption>
                {videoFailed && <p className="fine-print" role="status">No pudimos reproducir el video. Puedes seguir con las reglas y el ejemplo de abajo.</p>}
                <details className="tutorial-transcript">
                    <summary>Leer las reglas del video</summary>
                    <p>Adivina cuatro dígitos diferentes. Un toro es un dígito correcto en la posición correcta. Una vaca es un dígito correcto en otra posición. Solo sabrás cuántos toros y vacas hay, no cuáles son.</p>
                </details>
            </figure>
            <div className="tutorial-example">
                <span className="eyebrow">EN ESTE EJEMPLO, EL SECRETO ES</span>
                <div className="code-tiles small">{'1234'.split('').map((digit, i) => <span className="code-tile" key={i}>{digit}</span>)}</div>
                <p>Vamos a probar con <strong>1478</strong>. ¿Qué pistas recibimos?</p>
                <button className="ranch-button primary" onClick={() => setRevealed(true)} disabled={revealed}>
                    {revealed ? '¡Pistas descubiertas!' : 'Probar 1478'} <Icon name="spark" />
                </button>
            </div>
            {revealed && (
                <div className="tutorial-reveal" role="status">
                    <div className="lesson"><Mascot animal="bull" /><div><strong>1 toro</strong><p>El <b>1</b> está y en su lugar.</p></div></div>
                    <div className="lesson"><Mascot animal="cow" /><div><strong>1 vaca</strong><p>El <b>4</b> está, pero en otro lugar.</p></div></div>
                    <p className="fine-print">Durante la partida solo sabrás cuántos toros y vacas hay, no qué dígitos son. ¡Ahí está el reto!</p>
                </div>
            )}
            <button className="ranch-button ink tutorial-done" onClick={onDone}>
                {revealed ? '¡Entendido, a jugar!' : 'Ya sé jugar, saltar tutorial'} <Icon name="arrow" />
            </button>
        </section>
    );
}
