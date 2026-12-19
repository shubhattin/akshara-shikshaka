import { createFileRoute } from '@tanstack/react-router';
import Landing from './-Landing';

export const Route = createFileRoute('/(public)/')({
  component: PublicIndex,
  head: () => ({
    meta: [
      {
        title: 'Akshara - Learn Sanskrit in any Script, from Scratch'
      },
      {
        name: 'description',
        content:
          'Master Sanskrit and Indian scripts simultaneously, from scratch, through an immersive, hands-on experience. Write, practice, and perfect your skills in Devanagari, Telugu, Kannada, Malayalam, and more—with guided gestures, authentic pronunciations, and real-time feedback.'
      },
      {
        name: 'keywords',
        content:
          'Sanskrit, learning, scripts, akshara, varnas, Devanagari, Telugu, Kannada, Malayalam, Gujarati, Bengali, Odia, Indian scripts'
      }
    ]
  })
});

function PublicIndex() {
  return <Landing />;
}
