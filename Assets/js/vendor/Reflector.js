( function () {

	class Reflector extends THREE.Mesh {

		constructor( geometry, options = {} ) {

			super( geometry );
			this.type = 'Reflector';
			const scope = this;
			const color = options.color !== undefined ? new THREE.Color( options.color ) : new THREE.Color( 0x7F7F7F );
			const textureWidth = options.textureWidth || 512;
			const textureHeight = options.textureHeight || 512;
			const clipBias = options.clipBias || 0;
			const shader = options.shader || Reflector.ReflectorShader;
			const fadeStart = options.fadeStart !== undefined ? options.fadeStart : 0.0;
			const fadeEnd = options.fadeEnd !== undefined ? options.fadeEnd : 500.0;
			const reflectivity = options.reflectivity !== undefined ? options.reflectivity : 0.42;

			const reflectorPlane = new THREE.Plane();
			const worldClipPlane = new THREE.Plane();
			const normal = new THREE.Vector3();
			const reflectorWorldPosition = new THREE.Vector3();
			const cameraWorldPosition = new THREE.Vector3();
			const rotationMatrix = new THREE.Matrix4();
			const lookAtPosition = new THREE.Vector3( 0, 0, - 1 );
			const clipPlane = new THREE.Vector4();
			const view = new THREE.Vector3();
			const target = new THREE.Vector3();
			const q = new THREE.Vector4();
			const textureMatrix = new THREE.Matrix4();
			const virtualPerspCamera = new THREE.PerspectiveCamera();
			const virtualOrthoCamera = new THREE.OrthographicCamera( - 1, 1, 1, - 1, - 1000, 1000 );

			const parameters = {
				minFilter: THREE.LinearFilter,
				magFilter: THREE.LinearFilter,
				format: THREE.RGBAFormat
			};
			const renderTarget = new THREE.WebGLRenderTarget( textureWidth, textureHeight, parameters );

			if ( ! THREE.MathUtils.isPowerOfTwo( textureWidth ) || ! THREE.MathUtils.isPowerOfTwo( textureHeight ) ) {

				renderTarget.texture.generateMipmaps = false;

			}

			const material = new THREE.ShaderMaterial( {
				uniforms: THREE.UniformsUtils.clone( shader.uniforms ),
				fragmentShader: shader.fragmentShader,
				vertexShader: shader.vertexShader,
				transparent: true,
				depthWrite: false
			} );
			material.uniforms[ 'tDiffuse' ].value = renderTarget.texture;
			material.uniforms[ 'color' ].value = color;
			material.uniforms[ 'textureMatrix' ].value = textureMatrix;
			if ( material.uniforms[ 'uFadeStart' ] ) material.uniforms[ 'uFadeStart' ].value = fadeStart;
			if ( material.uniforms[ 'uFadeEnd' ] ) material.uniforms[ 'uFadeEnd' ].value = fadeEnd;
			if ( material.uniforms[ 'uReflectivity' ] ) material.uniforms[ 'uReflectivity' ].value = reflectivity;
			this.material = material;

			this.setFadeOptions = function ( opts = {} ) {

				if ( opts.fadeStart !== undefined && material.uniforms[ 'uFadeStart' ] ) {
					material.uniforms[ 'uFadeStart' ].value = opts.fadeStart;
				}
				if ( opts.fadeEnd !== undefined && material.uniforms[ 'uFadeEnd' ] ) {
					material.uniforms[ 'uFadeEnd' ].value = opts.fadeEnd;
				}
				if ( opts.reflectivity !== undefined && material.uniforms[ 'uReflectivity' ] ) {
					material.uniforms[ 'uReflectivity' ].value = opts.reflectivity;
				}
				if ( opts.color !== undefined && material.uniforms[ 'color' ] ) {
					material.uniforms[ 'color' ].value.set( opts.color );
				}

			};

			this.getVirtualCameras = function () {

				return {
					perspective: virtualPerspCamera,
					orthographic: virtualOrthoCamera
				};

			};

			this.onBeforeRender = function ( renderer, scene, camera ) {

				if ( ! camera || ! renderer || ! scene ) return;

				reflectorWorldPosition.setFromMatrixPosition( scope.matrixWorld );
				cameraWorldPosition.setFromMatrixPosition( camera.matrixWorld );
				rotationMatrix.extractRotation( scope.matrixWorld );
				normal.set( 0, 0, 1 );
				normal.applyMatrix4( rotationMatrix );
				normal.normalize();

				view.subVectors( reflectorWorldPosition, cameraWorldPosition );

				// Avoid rendering when reflector is facing away from camera
				if ( view.dot( normal ) > 0 ) return;

				view.reflect( normal ).negate();
				view.add( reflectorWorldPosition );

				rotationMatrix.extractRotation( camera.matrixWorld );
				lookAtPosition.set( 0, 0, - 1 );
				lookAtPosition.applyMatrix4( rotationMatrix );
				lookAtPosition.add( cameraWorldPosition );

				target.subVectors( reflectorWorldPosition, lookAtPosition );
				target.reflect( normal ).negate();
				target.add( reflectorWorldPosition );

				const isOrtho = Boolean( camera.isOrthographicCamera );
				const activeVirtualCamera = isOrtho ? virtualOrthoCamera : virtualPerspCamera;

				activeVirtualCamera.position.copy( view );
				activeVirtualCamera.up.set( 0, 1, 0 );
				activeVirtualCamera.up.applyMatrix4( rotationMatrix );
				activeVirtualCamera.up.reflect( normal );
				activeVirtualCamera.lookAt( target );
				activeVirtualCamera.updateMatrixWorld( true );

				let useGlobalClipPlane = false;

				if ( isOrtho ) {

					// True Orthographic Planar Reflection (avoids Lengyel's oblique perspective elements[14] === 0 division by zero)
					virtualOrthoCamera.left = camera.left;
					virtualOrthoCamera.right = camera.right;
					virtualOrthoCamera.top = camera.top;
					virtualOrthoCamera.bottom = camera.bottom;
					virtualOrthoCamera.zoom = camera.zoom;
					virtualOrthoCamera.near = camera.near;
					virtualOrthoCamera.far = camera.far;

					if ( camera.view && camera.view.enabled ) {
						virtualOrthoCamera.setViewOffset(
							camera.view.fullWidth,
							camera.view.fullHeight,
							camera.view.offsetX,
							camera.view.offsetY,
							camera.view.width,
							camera.view.height
						);
					} else if ( virtualOrthoCamera.view && virtualOrthoCamera.view.enabled ) {
						virtualOrthoCamera.clearViewOffset();
					}

					virtualOrthoCamera.updateProjectionMatrix();

					const pm = virtualOrthoCamera.projectionMatrix;
					for ( let i = 0; i < 16; i ++ ) {
						if ( ! Number.isFinite( pm.elements[ i ] ) ) return;
					}

					textureMatrix.set(
						0.5, 0.0, 0.0, 0.5,
						0.0, 0.5, 0.0, 0.5,
						0.0, 0.0, 0.5, 0.5,
						0.0, 0.0, 0.0, 1.0
					);
					textureMatrix.multiply( virtualOrthoCamera.projectionMatrix );
					textureMatrix.multiply( virtualOrthoCamera.matrixWorldInverse );
					textureMatrix.multiply( scope.matrixWorld );

					// World-space clip plane keeping geometry on the camera-facing (+normal) side of the floor
					worldClipPlane.setFromNormalAndCoplanarPoint( normal, reflectorWorldPosition );
					worldClipPlane.constant += clipBias;
					useGlobalClipPlane = true;

				} else {

					virtualPerspCamera.far = camera.far; // Used in WebGLBackground
					virtualPerspCamera.near = camera.near;
					virtualPerspCamera.projectionMatrix.copy( camera.projectionMatrix );

					const projectionMatrix = virtualPerspCamera.projectionMatrix;
					if ( Math.abs( projectionMatrix.elements[ 0 ] ) < 1e-8 ||
					     Math.abs( projectionMatrix.elements[ 5 ] ) < 1e-8 ||
					     Math.abs( projectionMatrix.elements[ 14 ] ) < 1e-8 ) {
						return;
					}

					textureMatrix.set(
						0.5, 0.0, 0.0, 0.5,
						0.0, 0.5, 0.0, 0.5,
						0.0, 0.0, 0.5, 0.5,
						0.0, 0.0, 0.0, 1.0
					);
					textureMatrix.multiply( virtualPerspCamera.projectionMatrix );
					textureMatrix.multiply( virtualPerspCamera.matrixWorldInverse );
					textureMatrix.multiply( scope.matrixWorld );

					// Oblique near-plane clipping (Lengyel) for PerspectiveCamera
					reflectorPlane.setFromNormalAndCoplanarPoint( normal, reflectorWorldPosition );
					reflectorPlane.applyMatrix4( virtualPerspCamera.matrixWorldInverse );
					clipPlane.set( reflectorPlane.normal.x, reflectorPlane.normal.y, reflectorPlane.normal.z, reflectorPlane.constant );

					q.x = ( Math.sign( clipPlane.x ) + projectionMatrix.elements[ 8 ] ) / projectionMatrix.elements[ 0 ];
					q.y = ( Math.sign( clipPlane.y ) + projectionMatrix.elements[ 9 ] ) / projectionMatrix.elements[ 5 ];
					q.z = - 1.0;
					q.w = ( 1.0 + projectionMatrix.elements[ 10 ] ) / projectionMatrix.elements[ 14 ];

					const dotQ = clipPlane.dot( q );
					if ( ! Number.isFinite( dotQ ) || Math.abs( dotQ ) < 1e-8 ) return;
					clipPlane.multiplyScalar( 2.0 / dotQ );

					projectionMatrix.elements[ 2 ] = clipPlane.x;
					projectionMatrix.elements[ 6 ] = clipPlane.y;
					projectionMatrix.elements[ 10 ] = clipPlane.z + 1.0 - clipBias;
					projectionMatrix.elements[ 14 ] = clipPlane.w;

				}

				renderTarget.texture.encoding = renderer.outputEncoding;
				scope.visible = false;

				const currentRenderTarget = renderer.getRenderTarget();
				const currentXrEnabled = renderer.xr ? renderer.xr.enabled : false;
				const currentShadowAutoUpdate = renderer.shadowMap ? renderer.shadowMap.autoUpdate : false;
				const prevClippingPlanes = renderer.clippingPlanes;

				try {

					if ( renderer.xr ) renderer.xr.enabled = false;
					if ( renderer.shadowMap ) renderer.shadowMap.autoUpdate = false;

					if ( useGlobalClipPlane ) {
						const existing = Array.isArray( prevClippingPlanes ) ? prevClippingPlanes : [];
						renderer.clippingPlanes = existing.concat( [ worldClipPlane ] );
					}

					renderer.setRenderTarget( renderTarget );
					if ( renderer.state && renderer.state.buffers && renderer.state.buffers.depth ) {
						renderer.state.buffers.depth.setMask( true );
					}

					if ( renderer.autoClear === false ) renderer.clear();
					renderer.render( scene, activeVirtualCamera );

				} finally {

					if ( useGlobalClipPlane ) {
						renderer.clippingPlanes = prevClippingPlanes;
					}
					if ( renderer.xr ) renderer.xr.enabled = currentXrEnabled;
					if ( renderer.shadowMap ) renderer.shadowMap.autoUpdate = currentShadowAutoUpdate;
					renderer.setRenderTarget( currentRenderTarget );

					const viewport = camera.viewport;
					if ( viewport !== undefined && renderer.state && typeof renderer.state.viewport === 'function' ) {
						renderer.state.viewport( viewport );
					}

					scope.visible = true;

				}

			};

			this.getRenderTarget = function () {

				return renderTarget;

			};

			this.dispose = function () {

				if ( renderTarget && typeof renderTarget.dispose === 'function' ) {
					renderTarget.dispose();
				}
				if ( material && typeof material.dispose === 'function' ) {
					material.dispose();
				}

			};

		}

	}

	Reflector.prototype.isReflector = true;
	Reflector.ReflectorShader = {
		uniforms: {
			'color': {
				value: null
			},
			'tDiffuse': {
				value: null
			},
			'textureMatrix': {
				value: null
			},
			'uFadeStart': {
				value: 0.0
			},
			'uFadeEnd': {
				value: 500.0
			},
			'uReflectivity': {
				value: 0.42
			}
		},
		vertexShader:
  /* glsl */
  `
		uniform mat4 textureMatrix;
		varying vec4 vUv;
		varying vec3 vLocalPos;

		void main() {

			vLocalPos = position;
			vUv = textureMatrix * vec4( position, 1.0 );

			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,
		fragmentShader:
  /* glsl */
  `
		uniform vec3 color;
		uniform sampler2D tDiffuse;
		uniform float uFadeStart;
		uniform float uFadeEnd;
		uniform float uReflectivity;
		varying vec4 vUv;
		varying vec3 vLocalPos;

		void main() {

			float wSafe = max( abs( vUv.w ), 1e-5 );
			vec2 projUv = vUv.xy / wSafe;
			vec4 base = texture2D( tDiffuse, clamp( projUv, vec2( 0.001 ), vec2( 0.999 ) ) );

			// Radial studio fade outward from model base center
			float radialDist = length( vLocalPos.xy );
			float radialFade = 1.0 - smoothstep( uFadeStart, max( uFadeEnd, uFadeStart + 0.001 ), radialDist );

			// Smooth vertical distance falloff downward from contact horizon
			float verticalFalloff = mix( 0.25, 1.0, smoothstep( 0.04, 0.52, clamp( projUv.y, 0.0, 1.0 ) ) );

			float alpha = clamp( radialFade * radialFade * verticalFalloff * uReflectivity, 0.0, 0.92 );
			vec3 tinted = mix( base.rgb, base.rgb * color, 0.28 );

			gl_FragColor = vec4( tinted, alpha );

		}`
	};

	THREE.Reflector = Reflector;

} )();
