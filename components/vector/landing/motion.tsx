'use client';
import { useEffect } from 'react';
export default function LandingMotion() {
  useEffect(() => {
    const header = document.querySelector('.home-header');
    const update = () => header?.classList.toggle('scrolled', scrollY > 4);
    update();
    window.addEventListener('scroll', update, { passive: true });
    const observer = new IntersectionObserver(
      (entries) =>
        entries.forEach(({ target, isIntersecting }) => {
          if (isIntersecting) {
            target.classList.add('arrived');
            observer.unobserve(target);
          }
        }),
      { threshold: 0.05 },
    );
    document.querySelectorAll('[data-reveal]').forEach((el) => observer.observe(el));
    return () => {
      window.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, []);
  return null;
}
