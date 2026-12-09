//go:build ignore

// This program generates the TeleStream Bot icon (app_icon.ico) used for
// the executable and system tray. Run:  go run gen_icon.go
package main

import (
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"os"
)

func main() {
	sizes := []int{16, 32, 48, 64, 128, 256}

	for _, s := range sizes {
		img := drawIcon(s)
		f, _ := os.Create(fmt.Sprintf("cmd/tsb/winres/icon_%d.png", s))
		png.Encode(f, img)
		f.Close()
	}
}

func drawIcon(size int) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, size, size))
	s := float64(size)

	// Background: rounded dark blue-gray
	bgColor := color.RGBA{25, 28, 40, 255}
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			img.Set(x, y, bgColor)
		}
	}

	// Draw rounded rectangle background
	radius := s * 0.18
	fillRoundRect(img, 0, 0, s, s, radius, color.RGBA{30, 35, 55, 255})

	// Draw a TV/monitor shape
	// Monitor body
	monL := s * 0.12
	monT := s * 0.14
	monR := s * 0.88
	monB := s * 0.68
	monRadius := s * 0.06
	fillRoundRect(img, monL, monT, monR, monB, monRadius, color.RGBA{55, 65, 95, 255})

	// Screen area (inner glow)
	scrL := monL + s*0.04
	scrT := monT + s*0.04
	scrR := monR - s*0.04
	scrB := monB - s*0.04
	scrRadius := s * 0.03
	fillRoundRect(img, scrL, scrT, scrR, scrB, scrRadius, color.RGBA{40, 50, 80, 255})

	// Play triangle on screen
	cx := s * 0.5
	cy := (scrT + scrB) / 2.0
	triSize := s * 0.14
	playColor := color.RGBA{100, 180, 255, 255}
	for y := 0; y < size; y++ {
		for x := 0; x < size; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			if pointInTriangle(fx, fy, cx-triSize*0.4, cy-triSize, cx+triSize*0.8, cy, cx-triSize*0.4, cy+triSize) {
				img.Set(x, y, playColor)
			}
		}
	}

	// Monitor stand (vertical line)
	standW := s * 0.06
	standL := cx - standW/2
	standR := cx + standW/2
	standT := monB
	standB := monB + s*0.10
	fillRect(img, standL, standT, standR, standB, color.RGBA{55, 65, 95, 255})

	// Monitor base
	baseW := s * 0.30
	baseH := s * 0.04
	baseL := cx - baseW/2
	baseR := cx + baseW/2
	baseT := standB
	baseB := baseT + baseH
	baseRadius := s * 0.02
	fillRoundRect(img, baseL, baseT, baseR, baseB, baseRadius, color.RGBA{55, 65, 95, 255})

	// Stream wave arcs (right side of play button)
	waveColor := color.RGBA{80, 160, 240, 200}
	for i := 0; i < 3; i++ {
		r := s*0.08 + float64(i)*s*0.06
		arcCx := cx + triSize*0.3
		arcCy := cy
		drawArc(img, arcCx, arcCy, r, -math.Pi/4, math.Pi/4, s*0.015, waveColor)
	}

	return img
}

func fillRoundRect(img *image.RGBA, l, t, r, b, radius float64, c color.RGBA) {
	for y := int(t); y < int(b)+1 && y < img.Bounds().Max.Y; y++ {
		for x := int(l); x < int(r)+1 && x < img.Bounds().Max.X; x++ {
			fx, fy := float64(x)+0.5, float64(y)+0.5
			if fx < l || fx > r || fy < t || fy > b {
				continue
			}
			// Check corners
			if fx < l+radius && fy < t+radius {
				if dist(fx, fy, l+radius, t+radius) > radius {
					continue
				}
			} else if fx > r-radius && fy < t+radius {
				if dist(fx, fy, r-radius, t+radius) > radius {
					continue
				}
			} else if fx < l+radius && fy > b-radius {
				if dist(fx, fy, l+radius, b-radius) > radius {
					continue
				}
			} else if fx > r-radius && fy > b-radius {
				if dist(fx, fy, r-radius, b-radius) > radius {
					continue
				}
			}
			img.Set(x, y, c)
		}
	}
}

func fillRect(img *image.RGBA, l, t, r, b float64, c color.RGBA) {
	for y := int(t); y < int(b)+1 && y < img.Bounds().Max.Y; y++ {
		for x := int(l); x < int(r)+1 && x < img.Bounds().Max.X; x++ {
			img.Set(x, y, c)
		}
	}
}

func dist(x1, y1, x2, y2 float64) float64 {
	dx, dy := x1-x2, y1-y2
	return math.Sqrt(dx*dx + dy*dy)
}

func pointInTriangle(px, py, x1, y1, x2, y2, x3, y3 float64) bool {
	d1 := sign(px, py, x1, y1, x2, y2)
	d2 := sign(px, py, x2, y2, x3, y3)
	d3 := sign(px, py, x3, y3, x1, y1)
	hasNeg := (d1 < 0) || (d2 < 0) || (d3 < 0)
	hasPos := (d1 > 0) || (d2 > 0) || (d3 > 0)
	return !(hasNeg && hasPos)
}

func sign(px, py, x1, y1, x2, y2 float64) float64 {
	return (px-x2)*(y1-y2) - (x1-x2)*(py-y2)
}

func drawArc(img *image.RGBA, cx, cy, r, startAngle, endAngle, thickness float64, c color.RGBA) {
	minX := int(cx - r - thickness)
	maxX := int(cx+r+thickness) + 1
	minY := int(cy - r - thickness)
	maxY := int(cy+r+thickness) + 1
	for y := minY; y <= maxY && y < img.Bounds().Max.Y; y++ {
		for x := minX; x <= maxX && x < img.Bounds().Max.X; x++ {
			if x < 0 || y < 0 {
				continue
			}
			fx, fy := float64(x)+0.5, float64(y)+0.5
			dx, dy := fx-cx, fy-cy
			d := math.Sqrt(dx*dx + dy*dy)
			if math.Abs(d-r) > thickness {
				continue
			}
			angle := math.Atan2(dy, dx)
			if angle >= startAngle && angle <= endAngle {
				img.Set(x, y, c)
			}
		}
	}
}
